import sharp from 'sharp';
import { z } from 'zod';
import { LightspeedApiError, LightspeedClient, LightspeedTransportError } from '@lightspeed-ai/sdk';
import {
  ASPECT_RATIO_RE,
  BackendError,
  MODEL_ID_RE,
  SIZE_RE,
  canonicalRatio,
  parseAspectRatio,
  type Asset,
  type GenerateContext,
  type GeneratedImage,
  type ImageBackend,
  type JsonValue,
  type ModelSpec,
  type OutputFormat,
  type ResolvedRequest,
} from '@imaginator/core';
import type { LightspeedConfig } from '../config.js';

/**
 * Lightspeed's model API: `models/list` and `models/read` say which image
 * models a universe has and what each one takes, `models/call` makes the
 * images. Lightspeed holds the keys of the providers, repeats a call that
 * failed for a moment, and answers within five minutes.
 */

// The parts of the API that are used here.

interface ModelView {
  providerId: string;
  apiKind: string;
  model: string;
  displayName: string;
  inputTypes?: string[];
  pricing?: { input?: string; output?: string };
  visibility?: 'shown' | 'hidden';
  visibilityReason?: string;
}
interface ProviderView {
  providerId: string;
  credential: string;
  error?: string;
}
interface OptionSchema {
  type?: string;
  enum?: string[];
  maximum?: number;
}
interface OptionsSchema {
  properties?: Record<string, OptionSchema>;
}
interface CallResponse {
  images?: Array<{ blobRef: string; mediaType: string; width: number; height: number }>;
  usage?: Record<string, unknown>;
}

interface Route {
  view: ModelView;
  options: Record<string, OptionSchema>;
}

/** Options that rows own under their own names, or that columns have a field for. */
const NOT_SETTINGS = ['aspect_ratio', 'size', 'seed', 'output_format', 'count'];
/** What one call takes; a model with a lower limit says so itself. */
const MAX_INPUT_IMAGES = 16;
const DETAIL_REQUESTS = 8;
const INPUT_MIMES = ['image/png', 'image/jpeg', 'image/webp'];

export class LightspeedBackend implements ImageBackend {
  readonly name = 'Lightspeed';
  private readonly client: LightspeedClient;
  private readonly modelsPath: string;
  private routes = new Map<string, Route>();

  constructor(config: LightspeedConfig, client?: LightspeedClient) {
    this.client = client ?? new LightspeedClient({ endpoint: config.url, token: config.token, universe: config.universe });
    this.modelsPath = `/universes/${encodeURIComponent(config.universe)}/models`;
  }

  async models(): Promise<{ models: ModelSpec[]; problem?: string }> {
    const listed = await this.client.request<{ models: ModelView[]; providers: ProviderView[] }>({
      method: 'GET',
      path: this.modelsPath,
      query: { operation: 'image' },
    });
    // The first API of a provider wins if several serve a model.
    const views = new Map<string, ModelView>();
    for (const view of listed.models) {
      const id = `${view.providerId}/${view.model}`;
      if (MODEL_ID_RE.test(id) && !views.has(id)) views.set(id, view);
    }
    const routes = new Map<string, Route>();
    const waiting = [...views];
    await Promise.all(
      Array.from({ length: DETAIL_REQUESTS }, async () => {
        for (let next = waiting.shift(); next; next = waiting.shift()) {
          const [id, view] = next;
          const { optionsSchema } = await this.client.request<{ optionsSchema: OptionsSchema }>({
            method: 'GET',
            path: `${this.modelsPath}/details`,
            query: { providerId: view.providerId, apiKind: view.apiKind, model: view.model },
          });
          routes.set(id, { view, options: optionsSchema.properties ?? {} });
        }
      }),
    );
    this.routes = routes;
    const failed = listed.providers.filter((p) => p.credential === 'configured' && p.error);
    return {
      models: [...views.keys()].map((id) => specOf(id, routes.get(id)!)),
      ...(failed.length ? { problem: failed.map((p) => `${p.providerId}: ${p.error}`).join('; ') } : {}),
    };
  }

  async generate(req: ResolvedRequest, ctx: GenerateContext): Promise<{ images: GeneratedImage[]; cost?: number; details?: JsonValue }> {
    const route = this.routes.get(req.model);
    if (!route) throw new BackendError(`model ${req.model} is not available`, { kind: 'unreachable' });
    const { providerId, apiKind, model } = route.view;

    const files = await Promise.all(
      req.inputs.map(async ({ asset, role }) => {
        const { bytes, mime } = await ctx.asset(asset);
        const { blobRef } = await sent(() => this.client.uploadFile(new Blob([bytes as Uint8Array<ArrayBuffer>]), { signal: ctx.signal }), ctx, 'nothing');
        return { role, file: { blobRef, mediaType: mime } };
      }),
    );
    const images = files.filter((f) => f.role !== 'mask').map((f) => f.file);
    const mask = files.find((f) => f.role === 'mask')?.file;
    const answer = await sent(
      () =>
        this.client.request<CallResponse>(
          {
            method: 'POST',
            path: `${this.modelsPath}/call`,
            body: {
              model: { providerId, apiKind, model },
              operation: 'image',
              input: { prompt: req.prompt, ...(images.length ? { images } : {}), ...(mask ? { mask } : {}) },
              options: optionsFor(req, route.options),
            },
          },
          { signal: ctx.signal },
        ),
      ctx,
      'images',
    );
    const made = await Promise.all(
      (answer.images ?? []).map(async (image) => {
        const bytes = await this.download(image.blobRef, ctx);
        return convert({ bytes, mime: image.mediaType }, req.common.outputFormat);
      }),
    );
    const cost = costOf(answer.usage, route.view.pricing);
    return {
      images: made,
      ...(cost !== undefined ? { cost } : {}),
      details: { apiKind, usage: (answer.usage ?? null) as JsonValue, blobs: (answer.images ?? []).map((i) => i.blobRef) },
    };
  }

  /** The image is paid for, so try a few times. Lightspeed keeps it for some days. */
  private async download(blobRef: string, ctx: GenerateContext): Promise<Uint8Array> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.client.readBlobBytes(blobRef, { signal: ctx.signal });
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        if (attempt === 4) throw new BackendError(`the image was made but could not be downloaded (${blobRef}): ${messageOf(e)}`, { code: 'download', cause: e });
        await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

function specOf(id: string, { view, options }: Route): ModelSpec {
  const pricing = view.pricing && priceOf(view.pricing);
  const takesImages = view.inputTypes?.includes('image') ?? true;
  // Only OpenAI's own API takes a mask.
  const takesMask = takesImages && view.apiKind === 'openai:images';
  const ratios = options.aspect_ratio?.enum?.filter((r) => ASPECT_RATIO_RE.test(r));
  const sizes = options.size?.enum?.filter((s) => SIZE_RE.test(s));
  return {
    id,
    name: view.displayName,
    kind: 'image',
    capabilities: {
      inputRoles: [...(takesImages ? (['init', 'reference'] as const) : []), ...(takesMask ? (['mask'] as const) : [])],
      maxInputImages: takesImages ? MAX_INPUT_IMAGES + (takesMask ? 1 : 0) : 0,
      commonKeys: [
        ...(options.aspect_ratio || options.size ? (['aspectRatio'] as const) : []),
        ...(options.size && (!options.size.enum || sizes?.length) ? (['size'] as const) : []),
        ...(options.seed ? (['seed'] as const) : []),
        // Converted here if the model has no choice of its own.
        'outputFormat',
      ],
      count: options.count?.maximum ?? 1,
      ...(ratios?.length ? { aspectRatios: ratios } : {}),
      ...(sizes?.length ? { sizes } : {}),
    },
    settings: settingsOf(options),
    validateRequest: (req, inputs) => validate(req, inputs, options),
    ...(pricing ? { pricing } : {}),
    ...(view.visibility === 'hidden' ? { notRecommended: view.visibilityReason ?? 'Not recommended.' } : {}),
  };
}

function settingsOf(options: Record<string, OptionSchema>): ModelSpec['settings'] {
  const properties = Object.fromEntries(Object.entries(options).filter(([key]) => !NOT_SETTINGS.includes(key)));
  return z.fromJSONSchema({ type: 'object', properties, additionalProperties: false } as Parameters<typeof z.fromJSONSchema>[0]) as ModelSpec['settings'];
}

function priceOf({ input, output }: NonNullable<ModelView['pricing']>): string | undefined {
  const dollars = (price: string | undefined, what: string) => (Number(price) > 0 ? `$${Number(Number(price).toFixed(2))} ${what}` : undefined);
  const parts = [dollars(input, 'in'), dollars(output, 'out')].filter(Boolean);
  return parts.length ? `${parts.join(', ')} per million tokens` : undefined;
}

function validate(req: ResolvedRequest, inputs: Asset[], options: Record<string, OptionSchema>): string[] {
  const errors: string[] = [];
  if (req.prompt.trim() === '') errors.push('prompt is empty');
  if (!options.aspect_ratio && req.common.aspectRatio !== undefined && !sizeForRatio(req.common.aspectRatio)) {
    errors.push(`aspectRatio ${req.common.aspectRatio} not supported (between 1:3 and 3:1)`);
  }
  req.inputs.forEach((input, i) => {
    const asset = inputs[i];
    if (!asset) return;
    if (!INPUT_MIMES.includes(asset.mime)) errors.push(`input ${asset.id} is ${asset.mime}; use png, jpeg or webp`);
    if (input.role !== 'mask') return;
    const target = inputs[input.maskFor!];
    if (req.inputs.slice(0, input.maskFor).some((other) => other.role !== 'mask')) errors.push('a mask works on the first input image only');
    if (asset.mime !== 'image/png') errors.push(`mask ${asset.id} must be a png with transparent parts`);
    if (target && (target.width !== asset.width || target.height !== asset.height)) {
      errors.push(`mask ${asset.id} (${asset.width}x${asset.height}) must match its init image ${target.id} (${target.width}x${target.height})`);
    }
  });
  if (req.inputs.filter((i) => i.role === 'mask').length > 1) errors.push('at most one mask');
  return errors;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

function optionsFor(req: ResolvedRequest, options: Record<string, OptionSchema>): Record<string, unknown> {
  const { aspectRatio, size, seed, outputFormat } = req.common;
  const format = options.output_format?.enum;
  return {
    ...req.settings,
    ...(req.count > 1 ? { count: req.count } : {}),
    // A size says the ratio too, and the two agree.
    ...(size !== undefined
      ? { size }
      : aspectRatio !== undefined
        ? options.aspect_ratio
          ? { aspect_ratio: aspectRatio }
          : { size: sizeForRatio(aspectRatio) }
        : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(outputFormat !== undefined && format?.includes(outputFormat) ? { output_format: outputFormat } : {}),
  };
}

const PRESETS: Record<string, string> = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536' };

/**
 * For models that take a size and no ratio: about one megapixel, both sides
 * divisible by 16. Undefined outside of 1:3 to 3:1.
 */
export function sizeForRatio(aspectRatio: string): string | undefined {
  const preset = PRESETS[canonicalRatio(aspectRatio) ?? ''];
  if (preset) return preset;
  const [w, h] = parseAspectRatio(aspectRatio) ?? [0, 0];
  const ratio = w / h;
  if (!(ratio >= 1 / 3 && ratio <= 3)) return undefined;
  // Round down the longer side, so that rounding never leaves the allowed range.
  const step = 16;
  const short = Math.round(Math.sqrt((1024 * 1024) / Math.max(ratio, 1 / ratio)) / step) * step;
  const long = Math.floor((short * Math.max(ratio, 1 / ratio)) / step) * step;
  return ratio >= 1 ? `${long}x${short}` : `${short}x${long}`;
}

/** What the provider says it cost, else an estimate from the tokens and the list price. */
export function costOf(usage: Record<string, unknown> | undefined, pricing: ModelView['pricing']): number | undefined {
  if (typeof usage?.cost === 'number') return usage.cost;
  const { input_tokens: input, output_tokens: output } = usage ?? {};
  if (typeof input !== 'number' || typeof output !== 'number' || !pricing?.input || !pricing.output) return undefined;
  return (input * Number(pricing.input) + output * Number(pricing.output)) / 1e6;
}

const FORMATS: Record<string, OutputFormat> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' };

/** The format that the row asks for. A vector drawing becomes a png, because a stored svg could carry scripts. */
async function convert(image: GeneratedImage, wanted: OutputFormat | undefined): Promise<GeneratedImage> {
  const has = FORMATS[image.mime];
  const format = wanted ?? has ?? 'png';
  if (format === has) return image;
  const quality = format === 'png' ? {} : { quality: 95 };
  return { bytes: new Uint8Array(await sharp(image.bytes).toFormat(format, quality).toBuffer()), mime: `image/${format}` };
}

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

/** Nothing left this machine. */
const NOT_SENT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];

/** Run a request, and say what its failure means. `costs` is what the request may have ordered. */
async function sent<T>(request: () => Promise<T>, ctx: GenerateContext, costs: 'nothing' | 'images'): Promise<T> {
  try {
    return await request();
  } catch (e) {
    if (ctx.signal.aborted) throw e;
    if (e instanceof LightspeedApiError) {
      // Lightspeed has already tried again where that could help. Only a full queue is new to it.
      throw new BackendError(e.message, { code: e.kind, retryable: e.status === 429, cause: e });
    }
    const safe = costs === 'nothing' || NOT_SENT.includes(codeOf(e)) || (e instanceof LightspeedTransportError && e.status !== undefined && e.status < 500);
    if (safe) throw new BackendError(`Lightspeed cannot be reached: ${messageOf(e)}`, { kind: 'unreachable', cause: e });
    throw new BackendError(`lost the connection to Lightspeed; the image may have been made and charged: ${messageOf(e)}`, { kind: 'ambiguous', code: 'connection_lost', cause: e });
  }
}

function codeOf(e: unknown): string {
  for (let cause = e; cause instanceof Error; cause = cause.cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (typeof code === 'string') return code;
  }
  return '';
}

export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
