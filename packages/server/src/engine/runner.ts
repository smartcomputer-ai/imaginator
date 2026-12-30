import fs from 'node:fs';
import fsp from 'node:fs/promises';
import {
  BackendError,
  type GenerateContext,
  type GenerateResult,
  type ImageBackend,
  type ModelRegistry,
  type StagedOutput,
} from '@imaginator/core';
import type { AssetStore, PlacedFile } from '../assets/store.js';
import type { ServerConfig } from '../config.js';
import type { GenerationRow } from '../db/schema.js';
import type { EventBus } from '../events/bus.js';
import type { Services } from '../services/index.js';

export class AbortReason extends Error {
  constructor(readonly reason: string) {
    super(`aborted: ${reason}`);
    this.name = 'AbortReason';
  }
}

export interface RunnerTestHooks {
  /** Called after `saving` is committed and before the images become assets. */
  beforeIngest?: (generationId: string, signal: AbortSignal) => Promise<void>;
}

interface InFlight {
  controller: AbortController;
  promise: Promise<void>;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The in-process job loop (DESIGN §4.2). The `generations` table is the
 * queue; this class only decides what to run and drives `execute()`.
 */
export class Runner {
  readonly hooks: RunnerTestHooks = {};
  private readonly inFlight = new Map<string, InFlight>();
  private stopped = true;
  private ticking = false;
  private tickAgain = false;
  private unsubscribe: (() => void) | undefined;
  /** Set while the backend cannot be reached: nothing is claimed until it fires. */
  private pause: NodeJS.Timeout | undefined;

  constructor(
    private readonly services: Services,
    private readonly registry: ModelRegistry,
    private readonly backend: ImageBackend,
    private readonly store: AssetStore,
    private readonly config: ServerConfig,
    private readonly bus: EventBus,
  ) {}

  /** Recovery for rows persisted mid-flight, then the pick loop. */
  async start(): Promise<void> {
    this.stopped = false;
    this.unsubscribe = this.bus.on((e) => {
      if (e.type === 'generation.updated' && e.status === 'queued') this.tick();
    });
    this.recover();
    this.tick();
  }

  /** Abort in-flight execution (no DB writes follow an abort) and wait for it to unwind. */
  async stop(timeoutMs = 5000): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearTimeout(this.pause);
    const entries = [...this.inFlight.values()];
    for (const e of entries) e.controller.abort(new AbortReason('shutdown'));
    await Promise.race([Promise.allSettled(entries.map((e) => e.promise)), new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  abort(ids: string[], reason: string): void {
    for (const id of ids) this.inFlight.get(id)?.controller.abort(new AbortReason(reason));
  }

  inFlightIds(): string[] {
    return [...this.inFlight.keys()];
  }

  /** Staged files referenced by unfinished generations; preserved by the tmp sweep. */
  stagedPathsInUse(): Set<string> {
    return new Set(this.services.generations.listByStatus(['saving']).flatMap((g) => (g.staged ?? []).map((s) => s.stagedPath)));
  }

  // -- pick loop ----------------------------------------------------------------

  tick(): void {
    if (this.stopped || this.pause) return;
    if (this.ticking) {
      this.tickAgain = true;
      return;
    }
    this.ticking = true;
    try {
      do {
        this.tickAgain = false;
        this.pickOnce();
      } while (this.tickAgain && !this.stopped);
    } catch (e) {
      this.config.log(`runner tick failed: ${(e as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }

  private pickOnce(): void {
    let free = this.config.concurrency - this.inFlight.size;
    const claimed = this.services.generations.claimQueued((g) => this.registry.has(g.request.model) && free-- > 0);
    for (const g of claimed) this.spawn(g);
  }

  private spawn(g: GenerationRow): void {
    const controller = new AbortController();
    const promise = this.execute(g, controller.signal)
      .catch((e) => this.config.log(`[${g.id}] execute crashed: ${(e as Error)?.stack ?? e}`))
      .finally(() => {
        this.inFlight.delete(g.id);
        this.tick();
      });
    this.inFlight.set(g.id, { controller, promise });
  }

  // -- boot recovery --------------------------------------------------------------

  private recover(): void {
    const gens = this.services.generations;
    for (const g of gens.listByStatus(['running'])) {
      gens.markNeedsAttention(g.id, 'the server restarted during the call; the image may have been made and charged, so it was not ordered again', 'restart');
    }
    for (const g of gens.listByStatus(['saving'])) this.spawn(g);
  }

  // -- execution --------------------------------------------------------------------

  private async execute(g: GenerationRow, signal: AbortSignal): Promise<void> {
    const gens = this.services.generations;
    try {
      if (g.status === 'saving') {
        await this.ingest(g.id, g.staged ?? [], signal);
        return;
      }
      const result = await this.generate(g, signal);
      if (result) await this.save(g, result, signal);
    } catch (e) {
      if (signal.aborted) {
        this.config.log(`[${g.id}] aborted (${(signal.reason as AbortReason)?.reason ?? 'unknown'}); state left as persisted`);
        return;
      }
      gens.markFailed(g.id, { message: `internal error: ${(e as Error)?.message ?? String(e)}`, code: 'internal', retryable: false });
    }
  }

  /** The finished images, or undefined when the generation has already got its end. */
  private async generate(g: GenerationRow, signal: AbortSignal): Promise<GenerateResult | undefined> {
    const gens = this.services.generations;
    const ctx: GenerateContext = {
      signal,
      asset: async (id) => {
        const a = this.services.assets.requireRow(id);
        return { bytes: await this.store.readOriginal(a.id, a.ext), mime: a.mime };
      },
    };
    for (let attempt = g.attempt; ; attempt++) {
      try {
        return await this.backend.generate(g.request, ctx);
      } catch (e) {
        if (signal.aborted) throw e;
        const { kind, retryable, code } = e instanceof BackendError ? e : new BackendError('');
        const error = { message: e instanceof Error ? e.message : String(e), retryable, ...(code !== undefined ? { code } : {}) };
        if (kind === 'unreachable') {
          this.config.log(`[${g.id}] ${error.message}; waiting`);
          this.waitForBackend();
          gens.markQueued(g.id);
          return undefined;
        }
        if (kind === 'ambiguous') {
          gens.markNeedsAttention(g.id, error.message, code ?? 'ambiguous');
          return undefined;
        }
        if (!retryable || attempt >= this.config.maxAttempts) {
          gens.markFailed(g.id, error);
          return undefined;
        }
        if (!gens.markRetrying(g.id, attempt + 1, error)) return undefined;
        this.config.log(`[${g.id}] attempt ${attempt} failed (${error.message}); retrying`);
        await sleep(this.config.retryBackoffMs * 2 ** (attempt - 1), signal);
      }
    }
  }

  private waitForBackend(): void {
    this.pause ??= setTimeout(() => {
      this.pause = undefined;
      this.tick();
    }, this.config.unreachableWaitMs);
  }

  /** Put the images on disk, commit `saving`, then make them assets. */
  private async save(g: GenerationRow, result: GenerateResult, signal: AbortSignal): Promise<void> {
    const staged: StagedOutput[] = [];
    for (const image of result.images) staged.push({ stagedPath: await this.store.stageBytes(image.bytes, image.mime), mime: image.mime });
    if (!this.services.generations.markSaving(g.id, staged, result.cost, result.details)) {
      for (const s of staged) await this.store.discardStaged(s.stagedPath);
      return;
    }
    if (this.hooks.beforeIngest) await this.hooks.beforeIngest(g.id, signal);
    await this.ingest(g.id, staged, signal);
  }

  /** Turn staged images into assets and mark `succeeded` in one transaction. Never calls the backend. */
  private async ingest(id: string, staged: StagedOutput[], signal: AbortSignal): Promise<void> {
    const placed: PlacedFile[] = [];
    try {
      if (staged.length === 0) throw new Error('the model returned no image');
      for (const { stagedPath, mime } of staged) {
        if (!fs.existsSync(stagedPath)) throw new Error(`staged image is missing: ${stagedPath}`);
        placed.push(await this.store.place(await this.store.analyze(stagedPath, mime), this.services.assets.allocateId()));
        signal.throwIfAborted();
      }
      if (this.services.generations.markSucceeded(id, placed)) {
        for (const p of placed) this.store.ensureThumb(p.id, p.ext).catch((e) => this.config.log(`thumbnail for ${p.id} failed: ${(e as Error).message}`));
      } else {
        for (const p of placed) await this.store.unplace(p);
      }
    } catch (e) {
      if (signal.aborted) {
        // Put moved files back so recovery can reuse them.
        for (const p of placed) await fsp.rename(p.finalPath, p.path).catch(() => {});
        throw e;
      }
      for (const p of placed) await this.store.unplace(p);
      this.services.generations.markFailed(id, { message: `the image could not be saved: ${(e as Error)?.message ?? String(e)}`, code: 'storage', retryable: false });
    }
  }
}
