import type { ImageBackend, ModelRegistry } from '@imaginator/core';

const REFRESH_MS = 10 * 60 * 1000;
const RETRY_MS = 15 * 1000;

/**
 * Keeps the registry filled from the backend. If the backend cannot be
 * reached, the last list stays. Before the first list, every cell waits for
 * its model, and images that exist are shown as always.
 */
export class ModelLoader {
  /** Why the list is missing or not complete. */
  problem: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly backend: ImageBackend,
    private readonly registry: ModelRegistry,
    private readonly onChange: () => void,
    private readonly log: (message: string) => void,
  ) {}

  async load(): Promise<void> {
    clearTimeout(this.timer);
    const before = ids(this.registry);
    let next = REFRESH_MS;
    try {
      const { models, problem } = await this.backend.models();
      this.registry.replace(models);
      this.note(problem);
      if (problem) next = RETRY_MS;
    } catch (e) {
      this.note(`${this.backend.name} cannot be reached: ${e instanceof Error ? e.message : String(e)}`);
      next = RETRY_MS;
    }
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.load(), next);
    this.timer.unref();
    if (ids(this.registry) !== before) this.onChange();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private note(problem: string | undefined): void {
    if (problem && problem !== this.problem) this.log(`models: ${problem}`);
    this.problem = problem;
  }
}

function ids(registry: ModelRegistry): string {
  return registry.list().map((m) => m.id).sort().join(' ');
}
