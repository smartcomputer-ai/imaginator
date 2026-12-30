import type { ModelId } from './ids.js';
import type { ModelSpec } from './model.js';

/**
 * The models that can be used right now. The list is replaced as a whole when
 * the backend reports a new one. A model can disappear and come back, so
 * nothing that is stored may depend on what is in here: a cell whose model is
 * missing waits (see `resolveCell`), and no hash contains a fact from a spec.
 */
export class ModelRegistry {
  private specs = new Map<ModelId, ModelSpec>();

  constructor(models: ModelSpec[] = []) {
    this.replace(models);
  }

  replace(models: ModelSpec[]): void {
    this.specs = new Map(models.map((spec) => [spec.id, spec]));
  }

  get(id: ModelId): ModelSpec | undefined {
    return this.specs.get(id);
  }

  has(id: ModelId): boolean {
    return this.specs.has(id);
  }

  list(): ModelSpec[] {
    return [...this.specs.values()];
  }
}
