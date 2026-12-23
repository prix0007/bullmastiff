/**
 * The model choice (ai-model-picker): `GET/PUT /api/ai/settings`. Settings-only, so it ships in the
 * lazy Settings chunk and never grows `app.js`. Read leniently: an unknown model reads as Opus (the
 * server's default), and a background model of null, "none" or anything unknown as "same as model".
 */
import { request, type CallOptions } from '../../api';
import { MODEL_OPTIONS } from './ai-card-model';

export interface AiModels {
  model: string;
  /** '' = background tasks use the same model. */
  background_model: string;
}

export type ModelField = keyof AiModels;

const known = (v: unknown): v is string => typeof v === 'string' && MODEL_OPTIONS.some((o) => o.value === v);

export function normaliseModels(raw: unknown): AiModels {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { model: known(r.model) ? r.model : MODEL_OPTIONS[0]!.value, background_model: known(r.background_model) ? r.background_model : '' };
}

export const aiModelApi = {
  get: async (o?: CallOptions) => normaliseModels(await request<unknown>('GET', '/api/ai/settings', undefined, o)),
  /** Save one field; '' for the background model is sent as null (same as model). */
  set: async (field: ModelField, value: string, o?: CallOptions) =>
    normaliseModels(await request<unknown>('PUT', '/api/ai/settings', { [field]: field === 'background_model' && !value ? null : value }, o)),
};
