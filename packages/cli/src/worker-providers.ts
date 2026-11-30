import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { configDirectory } from './config.js';

export const responsesBaseUrlEnv = 'CLQN_RESPONSES_BASE_URL';

function customBaseUrl(env: NodeJS.ProcessEnv) {
  try {
    const url = new URL(env[responsesBaseUrlEnv]?.trim() ?? '');
    if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(url.href)) return undefined;
    const base = url.href.replace(/\/+$/, '');
    return base.endsWith('/responses') ? undefined : base;
  } catch {
    return undefined;
  }
}

export const workerProviders = {
  openrouter: {
    label: 'OpenRouter',
    keyEnv: 'CLQN_OPENROUTER_API_KEY',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  deepseek: {
    label: 'DeepSeek',
    keyEnv: 'CLQN_DEEPSEEK_API_KEY',
    baseUrl: 'https://api.deepseek.com',
  },
  kimi: {
    label: 'Kimi Code',
    keyEnv: 'CLQN_KIMI_API_KEY',
    baseUrl: 'https://api.kimi.ai/coding/v1',
  },
  grok: {
    label: 'Grok',
    keyEnv: 'CLQN_GROK_API_KEY',
    baseUrl: 'https://api.x.ai/v1',
  },
  mistral: {
    label: 'Mistral',
    keyEnv: 'CLQN_MISTRAL_API_KEY',
    baseUrl: 'https://api.mistral.ai/v1',
  },
  qwen: {
    label: 'Qwen',
    keyEnv: 'CLQN_QWEN_API_KEY',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  },
  responses: {
    label: 'Custom Responses API',
    keyEnv: 'CLQN_RESPONSES_API_KEY',
    baseUrl: customBaseUrl,
  },
} as const;

export type WorkerProvider = keyof typeof workerProviders;

export const workerProviderId = (provider: WorkerProvider) => `clqn_${provider}`;

export function workerProviderProblem(provider: WorkerProvider, env = process.env) {
  const { keyEnv } = workerProviders[provider];
  if (!env[keyEnv]?.trim()) return `Set ${keyEnv}`;
  if (provider === 'responses' && !customBaseUrl(env))
    return `Set ${responsesBaseUrlEnv} to an HTTPS API base URL without credentials, a query, a fragment, or /responses`;
}

export function stripWorkerProviderKeys(env: NodeJS.ProcessEnv) {
  for (const { keyEnv } of Object.values(workerProviders)) delete env[keyEnv];
  delete env[responsesBaseUrlEnv];
}

export function applyWorkerProvider(provider: WorkerProvider, args: string[], env: NodeJS.ProcessEnv, live: boolean) {
  const problem = workerProviderProblem(provider, env);
  if (problem) throw new Error(problem);
  const { label, keyEnv, baseUrl } = workerProviders[provider];
  const url = typeof baseUrl === 'function' ? baseUrl(env) : baseUrl;
  const key = env[keyEnv];
  stripWorkerProviderKeys(env);
  env[keyEnv] = key;

  // Ignore the member's default Codex provider and keep other sessions' settings separate.
  const codexHome = resolve(configDirectory(), `${provider}-codex`);
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  env.CODEX_HOME = codexHome;
  const id = workerProviderId(provider);

  // `codex exec` ends with a stdin marker. Insert flags before it.
  args.splice(
    live ? args.length : args.length - 1,
    0,
    '-c',
    `model_provider="${id}"`,
    '-c',
    `model_providers.${id}={name=${JSON.stringify(label)},base_url=${JSON.stringify(url)},env_key="${keyEnv}",wire_api="responses"}`,
    '-c',
    `shell_environment_policy.exclude=["${keyEnv}"]`,
    '-c',
    'web_search="disabled"',
  );
}
