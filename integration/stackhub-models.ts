import { createOpenAI } from '@ai-sdk/openai';
import { env as workerEnv } from 'cloudflare:workers';

const env = workerEnv as typeof workerEnv & { ZERO_MODELS_ENABLED?: string; ZERO_MODELS_KEY?: string };
const inferenceOrigin = 'http://127.0.0.1:18193';
const setupOrigin = 'http://127.0.0.1:18194';

export const modelsEnabled = () => env.ZERO_MODELS_ENABLED === '1';

export async function modelSetupStatus(session: string) {
  try {
    const res = await fetch(setupOrigin + '/_models/local-ready', {
      headers: { Cookie: '__Host-stackhub_session=' + session },
      redirect: 'manual', signal: AbortSignal.timeout(5000),
    });
    await res.body?.cancel();
    return res.status;
  } catch {
    return 503;
  }
}

const defaultModel = 'models/default';
const modelId = /^[A-Za-z0-9_.:-]+(?:\/[A-Za-z0-9_.:-]+)+$/;
type ModelChoice = { id: string; name: string };
type Catalog = { status: 'ready' | 'setup' | 'unavailable'; models: ModelChoice[] };

export async function availableModels(): Promise<Catalog> {
  try {
    const res = await fetch(inferenceOrigin + '/v1/models', {
      headers: { Authorization: 'Bearer ' + env.ZERO_MODELS_KEY },
      redirect: 'manual', signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { status: res.status === 401 ? 'setup' : 'unavailable', models: [] };
    }
    const { data } = await res.json() as { data?: Array<{ id?: unknown; name?: unknown }> };
    const choices = new Map<string, ModelChoice>();
    for (const item of Array.isArray(data) ? data : []) {
      if (typeof item?.id !== 'string' || item.id.length > 220 || !modelId.test(item.id)) continue;
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 140) : item.id;
      choices.set(item.id, { id: item.id, name });
    }
    return choices.has(defaultModel) ? { status: 'ready', models: [...choices.values()] } : { status: 'setup', models: [] };
  } catch {
    return { status: 'unavailable', models: [] };
  }
}

export async function resolveChatModel(requested: unknown) {
  if (requested === undefined || requested === defaultModel) return defaultModel;
  if (typeof requested === 'string' && requested.length <= 220 && modelId.test(requested)) {
    const { models } = await availableModels();
    if (models.some(model => model.id === requested)) return requested;
  }
  throw new Error('The selected model is no longer available.');
}

export function zeroModel(structuredOutputs = false, model = defaultModel) {
  if (!modelsEnabled() || !env.ZERO_MODELS_KEY) throw new Error('Models is not configured.');
  return createOpenAI({
    name: 'stackhub-models',
    baseURL: inferenceOrigin + '/v1',
    // A private installation credential, not a model provider API key.
    apiKey: env.ZERO_MODELS_KEY,
    compatibility: 'compatible',
    fetch: (input, init) => fetch(input, { ...init, redirect: 'manual' }),
  }).chat(model, { structuredOutputs });
}
