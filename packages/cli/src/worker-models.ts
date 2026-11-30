import { modelIdSchema, supportedModelsSchema } from '@clqn/shared';
import { type WorkerProvider, workerProviders } from './worker-providers.js';

export type WorkerSource = WorkerProvider | 'antigravity';
export interface WorkerModel {
  id: string;
  source: WorkerSource;
  model: string;
}

export const workerSources = [...(Object.keys(workerProviders) as WorkerProvider[]), 'antigravity'] as const;

export function workerModel(id: string): WorkerModel | undefined {
  const colon = id.indexOf(':');
  const source = colon > 0 ? workerSources.find((value) => value === id.slice(0, colon)) : undefined;
  // Accept the original OpenRouter model entry format as well as explicit source:model IDs.
  const model = source ? id.slice(colon + 1) : id;
  if (!modelIdSchema.safeParse(id).success || !/^[\w.][\w./-]*(?::[\w.-]+)?$/.test(model)) return undefined;
  if (
    (!source || source === 'openrouter') &&
    (!/^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/.test(model) || model.startsWith('openrouter/'))
  )
    return undefined;
  return { id, source: source ?? 'openrouter', model };
}

export function parseWorkerModels(text: string): WorkerModel[] {
  if (!text.trim()) return [];
  const models = text.split(',').map((id) => workerModel(id.trim()));
  if (models.some((model) => !model))
    throw new Error('Enter comma-separated worker model IDs as source:model, such as deepseek:deepseek-flash');
  const entries = models as WorkerModel[];
  for (const source of workerSources) {
    const ids = entries.filter((entry) => entry.source === source).map(({ id }) => id);
    if (ids.length && !supportedModelsSchema.safeParse(ids).success)
      throw new Error('Each worker source supports up to 16 distinct model IDs');
  }
  return entries;
}
