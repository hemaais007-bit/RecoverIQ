import { MockModelClient } from './mock.ts';
import { DEFAULT_XAI_MODEL, GrokModelClient } from './grok.ts';
import { ModelError, type ModelClient } from './types.ts';

/**
 * Explicit model selection. MODEL_MODE must be set to "mock" or "live";
 * there is no default and no automatic fallback in either direction.
 *   MODEL_MODE=mock  -> deterministic MockModelClient ("Mock model" badge in UI)
 *   MODEL_MODE=live  -> GrokModelClient (requires XAI_API_KEY, XAI_MODEL)
 */
export function resolveModelClient(env: Record<string, string | undefined> = process.env): ModelClient {
  const mode = env.MODEL_MODE;
  if (mode === 'mock') return new MockModelClient();
  if (mode === 'live') {
    const apiKey = env.XAI_API_KEY;
    if (!apiKey) {
      throw new ModelError('MODEL_CONFIG', 'MODEL_MODE=live requires XAI_API_KEY to be set');
    }
    return new GrokModelClient({ apiKey, model: env.XAI_MODEL?.trim() || DEFAULT_XAI_MODEL });
  }
  throw new ModelError(
    'MODEL_CONFIG',
    'MODEL_MODE must be explicitly set to "mock" or "live" (no automatic model selection)',
  );
}
