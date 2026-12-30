import type { z } from 'zod';
import type { Asset, AssetKind, InputRole, ResolvedRequest } from './domain.js';
import type { AssetId, ModelId } from './ids.js';
import type { JsonValue } from './json.js';
import type { CommonKey } from './settings.js';

export interface ModelCapabilities {
  /** Empty = text-only. */
  inputRoles: InputRole[];
  maxInputImages: number;
  commonKeys: CommonKey[];
  /** Max outputs per request. */
  count: number;
  aspectRatios?: string[];
  sizes?: string[];
  outputFormats?: string[];
}

export interface ModelSpec {
  /** `provider/model`, e.g. `openai/gpt-image-2.6-flare`. */
  id: ModelId;
  name: string;
  kind: AssetKind;
  capabilities: ModelCapabilities;
  /** Model-specific keys, owned by columns. */
  settings: z.ZodObject<z.ZodRawShape>;
  /**
   * Validation beyond capabilities, such as mask and target sizes. `inputs`
   * matches `req.inputs` in order. Returns human-readable errors; empty = ok.
   */
  validateRequest?(req: ResolvedRequest, inputs: Asset[]): string[];
  /** One line shown in model pickers. */
  description?: string;
  /** One-line, human-readable list price. */
  pricing?: string;
  /** Why pickers should not suggest the model, e.g. that a newer one replaces it. It still works. */
  notRecommended?: string;
}

export interface GenerateContext {
  /** Aborted when the cell is cancelled or the server stops. */
  signal: AbortSignal;
  asset(id: AssetId): Promise<{ bytes: Uint8Array; mime: string }>;
}

export interface GeneratedImage {
  bytes: Uint8Array;
  mime: string;
}

export interface GenerateResult {
  images: GeneratedImage[];
  /** USD. Absent when nobody knows it. */
  cost?: number;
  /** Shown on the generation for debugging. */
  details?: JsonValue;
}

/** Where models and images come from: Lightspeed, or the mock. One call answers with the finished images. */
export interface ImageBackend {
  name: string;
  /** `problem` says why some models may be missing. */
  models(): Promise<{ models: ModelSpec[]; problem?: string }>;
  generate(req: ResolvedRequest, ctx: GenerateContext): Promise<GenerateResult>;
}

/** How a call failed. Anything else that is thrown counts as `failed` and is not retried. */
export class BackendError extends Error {
  /**
   * `ambiguous`: the request may have been carried out and charged.
   * `unreachable`: nothing was sent, and nothing else will get through either.
   */
  readonly kind: 'failed' | 'ambiguous' | 'unreachable';
  /** Nothing was charged and the same request may work in a moment. */
  readonly retryable: boolean;
  readonly code: string | undefined;
  constructor(message: string, opts: { kind?: BackendError['kind']; retryable?: boolean; code?: string; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'BackendError';
    this.kind = opts.kind ?? 'failed';
    this.retryable = opts.retryable ?? false;
    this.code = opts.code;
  }
}

/** The part of a model id before the first slash, which pickers group by. */
export function providerOf(modelId: ModelId): string {
  return modelId.slice(0, modelId.indexOf('/'));
}
