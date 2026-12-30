import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BackendError, type ResolvedRequest } from '@imaginator/core';
import { LightspeedBackend, costOf, sizeForRatio } from '../src/backend/lightspeed.js';
import { pngBytes } from './fixtures.js';

interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  auth: string | undefined;
  body: Buffer;
}
type Answer = { status?: number; json?: unknown; bytes?: Buffer; drop?: boolean };

/** A Lightspeed that answers what a test tells it to. */
let handlers: Record<string, (seen: Seen) => Answer | Promise<Answer>>;
let seen: Seen[];
let server: http.Server;
let backend: LightspeedBackend;

const OPENAI = { quality: { type: 'string', enum: ['low', 'high'] }, size: { type: 'string', pattern: '^(auto|[0-9]+x[0-9]+)$' }, output_format: { type: 'string', enum: ['png', 'jpeg'] }, count: { type: 'integer', minimum: 1, maximum: 10 } };
const ROUTER = { aspect_ratio: { type: 'string', enum: ['1:1', '16:9', '19.5:9', 'auto'] }, resolution: { type: 'string', enum: ['1K', '2K'] }, seed: { type: 'integer', minimum: 0 }, count: { type: 'integer', minimum: 1, maximum: 1 } };
const view = (providerId: string, model: string, more = {}) => ({ providerId, apiKind: `${providerId}:images`, model, displayName: model, inputTypes: ['text', 'image'], pricing: { input: '5', output: '30' }, ...more });

beforeEach(async () => {
  seen = [];
  handlers = {
    models: () => ({
      json: {
        models: [view('openai', 'painter'), view('openai', 'old-painter', { visibility: 'hidden', visibilityReason: 'Superseded.' }), view('openrouter', 'maker/brush'), view('openrouter', 'maker/words', { inputTypes: ['text'] }), view('openrouter', 'maker/brush:batch')],
        providers: [{ providerId: 'openai', credential: 'configured' }, { providerId: 'anthropic', credential: 'missing', error: 'not configured' }],
      },
    }),
    details: ({ query }) => ({ json: { model: {}, optionsSchema: { type: 'object', additionalProperties: false, properties: query.providerId === 'openai' ? OPENAI : ROUTER } } }),
    call: () => ({ json: { images: [{ blobRef: `sha256:${'a'.repeat(64)}`, mediaType: 'image/png', name: 'image-1.png', bytes: 1, width: 8, height: 8 }], usage: { cost: 0.04 } } }),
    blob: async () => ({ bytes: await pngBytes(8, 8) }),
  };
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = new URL(req.url!, 'http://x');
    const s: Seen = { method: req.method!, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, body: Buffer.concat(chunks) };
    seen.push(s);
    const name = s.path.endsWith('/models') ? 'models' : s.path.endsWith('/details') ? 'details' : s.path.endsWith('/call') ? 'call' : s.method === 'PUT' || s.path.endsWith('/presence') ? 'upload' : 'blob';
    const answer = name === 'upload' ? uploadAnswer(s) : await handlers[name]!(s);
    if (answer.drop) return req.socket.destroy();
    res.writeHead(answer.status ?? 200, { 'content-type': answer.bytes ? 'application/octet-stream' : 'application/json' });
    res.end(answer.bytes ?? JSON.stringify(answer.json));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  backend = new LightspeedBackend({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 'key', universe: 'studio' });
});
afterEach(() => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))));

/** Nothing is stored yet, and every upload is accepted. */
function uploadAnswer({ path, query, body }: Seen): Answer {
  if (path.endsWith('/presence')) return { json: { blobs: [query.blobRefs].flat().map((blobRef) => ({ blobRef, exists: false })) } };
  return { json: { blobRef: decodeURIComponent(path.split('/').at(-2)!), bytes: body.length } };
}

const request = (more: Partial<ResolvedRequest> = {}): ResolvedRequest => ({ model: 'openai/painter', prompt: 'a boat', inputs: [], count: 1, common: {}, settings: {}, droppedKeys: [], ...more });
const files: Record<string, Buffer> = {};
const ctx = (signal = new AbortController().signal) => ({ signal, asset: async (id: string) => ({ bytes: new Uint8Array(files[id]!), mime: 'image/png' }) });
const callBody = () => JSON.parse(seen.find((s) => s.path.endsWith('/call'))!.body.toString()) as { model: object; operation: string; input: Record<string, unknown>; options: Record<string, unknown> };
const failure = async (req = request()): Promise<BackendError> => {
  await backend.models();
  return backend.generate(req, ctx()).then(
    () => Promise.reject(new Error('it worked')),
    (e: unknown) => e as BackendError,
  );
};

describe('models from Lightspeed', () => {
  it('turns what a model takes into capabilities and settings', async () => {
    const { models, problem } = await backend.models();
    expect(problem).toBeUndefined();
    expect(models.map((m) => m.id)).toEqual(['openai/painter', 'openai/old-painter', 'openrouter/maker/brush', 'openrouter/maker/words']);
    expect(seen.every((s) => s.auth === 'Bearer key' && s.path.includes('/universes/studio/'))).toBe(true);
    const [painter, old, brush, words] = models as [(typeof models)[0], (typeof models)[0], (typeof models)[0], (typeof models)[0]];

    expect(painter.capabilities).toEqual({ inputRoles: ['init', 'reference', 'mask'], maxInputImages: 17, commonKeys: ['aspectRatio', 'size', 'outputFormat'], count: 10 });
    expect(painter.settings.strict().safeParse({ quality: 'low' }).success).toBe(true);
    expect(painter.settings.strict().safeParse({ quality: 'best' }).success).toBe(false);
    // The rows own these, under their own names.
    expect(painter.settings.strict().safeParse({ size: '1024x1024' }).success).toBe(false);
    expect(old.notRecommended).toBe('Superseded.');
    expect(brush.capabilities).toMatchObject({ inputRoles: ['init', 'reference'], commonKeys: ['aspectRatio', 'seed', 'outputFormat'], count: 1, aspectRatios: ['1:1', '16:9'] });
    expect(words.capabilities).toMatchObject({ inputRoles: [], maxInputImages: 0 });
  });

  it('says which provider could not be listed', async () => {
    handlers.models = () => ({ json: { models: [], providers: [{ providerId: 'openrouter', credential: 'configured', error: 'timed out' }] } });
    expect(await backend.models()).toEqual({ models: [], problem: 'openrouter: timed out' });
  });
});

describe('images from Lightspeed', () => {
  it('sends the prompt, files in order, the mask and the options in the words of the model', async () => {
    files.first = await pngBytes(8, 8);
    files.second = await pngBytes(9, 9);
    files.hole = await pngBytes(8, 8, { r: 0, g: 0, b: 0, alpha: 0 });
    await backend.models();
    const inputs: ResolvedRequest['inputs'] = [{ asset: 'first', role: 'init' }, { asset: 'hole', role: 'mask', maskFor: 0 }, { asset: 'second', role: 'reference' }];
    const result = await backend.generate(request({ inputs, count: 2, common: { aspectRatio: '16:9', outputFormat: 'png' }, settings: { quality: 'low' } }), ctx());

    const body = callBody();
    expect(body.model).toEqual({ providerId: 'openai', apiKind: 'openai:images', model: 'painter' });
    expect(body.operation).toBe('image');
    expect(body.options).toEqual({ quality: 'low', count: 2, size: '1360x768', output_format: 'png' });
    const refOf = async (bytes: Buffer) => `sha256:${Buffer.from(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))).toString('hex')}`;
    expect(body.input).toEqual({
      prompt: 'a boat',
      images: [{ blobRef: await refOf(files.first), mediaType: 'image/png' }, { blobRef: await refOf(files.second), mediaType: 'image/png' }],
      mask: { blobRef: await refOf(files.hole), mediaType: 'image/png' },
    });
    expect(result.images).toHaveLength(1);
    expect(result.cost).toBe(0.04);
  });

  it('passes a ratio and a seed on where the model has them, and converts the file type itself', async () => {
    await backend.models();
    const result = await backend.generate(request({ model: 'openrouter/maker/brush', common: { aspectRatio: '16:9', seed: 7, outputFormat: 'webp' } }), ctx());
    expect(callBody().options).toEqual({ aspect_ratio: '16:9', seed: 7 });
    expect(result.images[0]!.mime).toBe('image/webp');
    expect((await sharp(result.images[0]!.bytes).metadata()).format).toBe('webp');
  });

  it('stores a vector drawing as a png', async () => {
    handlers.call = () => ({ json: { images: [{ blobRef: `sha256:${'c'.repeat(64)}`, mediaType: 'image/svg+xml' }] } });
    handlers.blob = () => ({ bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><script>alert(1)</script></svg>') });
    await backend.models();
    const [image] = (await backend.generate(request(), ctx())).images;
    expect(await sharp(image!.bytes).metadata()).toMatchObject({ format: 'png', width: 20, height: 10 });
  });

  it('downloads again when that failed, because the image is paid for', async () => {
    let times = 0;
    const good = await pngBytes(8, 8);
    handlers.blob = () => (++times < 3 ? { status: 502, json: {} } : { bytes: good });
    await backend.models();
    await expect(backend.generate(request(), ctx())).resolves.toBeTruthy();
    expect(seen.filter((s) => s.path.endsWith('/call'))).toHaveLength(1);
  }, 15_000);

  it('checks masks before anything is sent', async () => {
    const [painter] = (await backend.models()).models;
    const asset = (id: string, width: number, mime = 'image/png') => ({ id, kind: 'image' as const, origin: { type: 'upload' as const }, mime, width, height: 8, bytes: 1, sha256: '', createdAt: '' });
    const check = (inputs: ResolvedRequest['inputs'], assets: ReturnType<typeof asset>[]) => painter!.validateRequest!(request({ inputs }), assets).join('; ');
    expect(check([{ asset: 'a', role: 'init' }, { asset: 'm', role: 'mask', maskFor: 0 }], [asset('a', 8), asset('m', 8)])).toBe('');
    expect(check([{ asset: 'a', role: 'init' }, { asset: 'm', role: 'mask', maskFor: 0 }], [asset('a', 8), asset('m', 9)])).toMatch(/must match its init image/);
    expect(check([{ asset: 'r', role: 'reference' }, { asset: 'a', role: 'init' }, { asset: 'm', role: 'mask', maskFor: 1 }], [asset('r', 8), asset('a', 8), asset('m', 8)])).toMatch(/first input image only/);
    expect(check([{ asset: 'g', role: 'init' }], [asset('g', 8, 'image/gif')])).toMatch(/use png, jpeg or webp/);
    expect(painter!.validateRequest!(request({ common: { aspectRatio: '5:1' } }), [])).toEqual(['aspectRatio 5:1 not supported (between 1:3 and 3:1)']);
  });
});

describe('failures', () => {
  const problem = (status: number, kind: string, detail: string) => () => ({ status, json: { type: 'about:blank', title: '', status, detail, kind } });

  it('a refusal fails with its reason and is not repeated', async () => {
    handlers.call = problem(422, 'modelAnswerRefused', 'openai declined: safety system');
    expect(await failure()).toMatchObject({ kind: 'failed', retryable: false, code: 'modelAnswerRefused', message: 'openai declined: safety system' });
  });

  it('a provider that stays unavailable is not repeated here: Lightspeed has tried three times', async () => {
    handlers.call = problem(503, 'modelUnavailable', 'overloaded');
    expect(await failure()).toMatchObject({ kind: 'failed', retryable: false, code: 'modelUnavailable' });
  });

  it('a connection that breaks during the call may have cost money', async () => {
    handlers.call = () => ({ drop: true });
    expect(await failure()).toMatchObject({ kind: 'ambiguous', code: 'connection_lost' });
  });

  it('a Lightspeed that is not there makes the work wait', async () => {
    await backend.models();
    await new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r())));
    await new Promise((r) => setTimeout(r, 50)); // until the client has noticed
    await expect(backend.generate(request(), ctx())).rejects.toMatchObject({ kind: 'unreachable' });
    await expect(backend.models()).rejects.toThrow();
    server = http.createServer();
    await new Promise<void>((r) => server.listen(0, r));
  });

  it('an aborted call closes the connection', async () => {
    const abort = new AbortController();
    handlers.call = () => new Promise((resolve) => setTimeout(() => (abort.abort(new Error('cancelled')), resolve({ json: {} })), 50));
    await backend.models();
    await expect(backend.generate(request(), ctx(abort.signal))).rejects.not.toBeInstanceOf(BackendError);
  });
});

describe('sizes and prices', () => {
  it('sizeForRatio gives about a megapixel, divisible by 16, within 3:1', () => {
    for (const ratio of ['1:1', '3:2', '2:3', '3:4', '4:3', '16:9', '9:16', '21:9', '3:1', '1:3', '5:4']) {
      const [w, h] = sizeForRatio(ratio)!.split('x').map(Number) as [number, number];
      const [a, b] = ratio.split(':').map(Number) as [number, number];
      expect(w % 16 + (h % 16), ratio).toBe(0);
      expect(w * h, ratio).toBeGreaterThan(900_000);
      expect(Math.max(w, h) / Math.min(w, h), ratio).toBeLessThanOrEqual(3);
      expect(Math.abs(w / h / (a / b) - 1), ratio).toBeLessThan(0.03);
    }
    expect(sizeForRatio('4:1')).toBeUndefined();
  });

  it('costOf prefers what the provider says, then tokens at the list price', () => {
    const pricing = { input: '5', output: '30' };
    expect(costOf({ cost: 0.136, input_tokens: 9, output_tokens: 9 }, pricing)).toBe(0.136);
    expect(costOf({ input_tokens: 1000, output_tokens: 1000 }, pricing)).toBeCloseTo(0.035);
    expect(costOf({ input_tokens: 1000, output_tokens: 1000 }, undefined)).toBeUndefined();
    expect(costOf(undefined, pricing)).toBeUndefined();
  });
});
