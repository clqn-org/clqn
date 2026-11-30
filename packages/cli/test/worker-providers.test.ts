import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyWorkerProvider,
  responsesBaseUrlEnv,
  stripWorkerProviderKeys,
  workerProviderId,
  workerProviderProblem,
  workerProviders,
} from '../src/worker-providers.js';

test('provider workers select their endpoint and keep other keys out of the process and task shell', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'clqn-provider-test-'));
  const previousDirectory = process.env.CLQN_CONFIG_DIR;
  process.env.CLQN_CONFIG_DIR = directory;
  t.after(async () => {
    if (previousDirectory === undefined) delete process.env.CLQN_CONFIG_DIR;
    else process.env.CLQN_CONFIG_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  });

  const provider = 'deepseek';
  const { keyEnv } = workerProviders[provider];
  const id = workerProviderId(provider);
  const inherited = {
    [keyEnv]: 'deepseek-test-key',
    [workerProviders.openrouter.keyEnv]: 'openrouter-test-key',
    [responsesBaseUrlEnv]: 'https://internal.example/v1',
    CODEX_HOME: '/ordinary-codex',
    PATH: '/test-bin',
  };
  for (const live of [false, true]) {
    const args = live ? ['app-server'] : ['exec', '-'];
    const env: NodeJS.ProcessEnv = { ...inherited };
    applyWorkerProvider(provider, args, env, live);
    assert.ok(args.includes(`model_provider="${id}"`));
    assert.ok(
      args.includes(
        `model_providers.${id}={name="DeepSeek",base_url="https://api.deepseek.com",env_key="${keyEnv}",wire_api="responses"}`,
      ),
    );
    assert.ok(args.includes(`shell_environment_policy.exclude=["${keyEnv}"]`));
    assert.doesNotMatch(args.join(' '), /test-key/);
    assert.equal(args.at(-1), live ? 'web_search="disabled"' : '-');
    assert.deepEqual(env, {
      [keyEnv]: inherited[keyEnv],
      CODEX_HOME: join(directory, 'deepseek-codex'),
      PATH: '/test-bin',
    });
  }

  const ordinary: NodeJS.ProcessEnv = { ...inherited };
  stripWorkerProviderKeys(ordinary);
  assert.deepEqual(ordinary, { CODEX_HOME: '/ordinary-codex', PATH: '/test-bin' });
});

test('a custom Responses provider accepts a clean HTTPS base URL and rejects credentials and request URLs', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'clqn-responses-test-'));
  const previousDirectory = process.env.CLQN_CONFIG_DIR;
  process.env.CLQN_CONFIG_DIR = directory;
  t.after(async () => {
    if (previousDirectory === undefined) delete process.env.CLQN_CONFIG_DIR;
    else process.env.CLQN_CONFIG_DIR = previousDirectory;
    await rm(directory, { recursive: true, force: true });
  });

  const { keyEnv } = workerProviders.responses;
  assert.equal(workerProviderProblem('responses', {}), `Set ${keyEnv}`);
  for (const url of [
    undefined,
    'http://example.test/v1',
    'https://secret@example.test/v1',
    'https://example.test/v1?api_key=secret',
    'https://example.test/v1#secret',
    'https://example.test/v1?',
    'https://example.test/v1/responses/',
  ]) {
    const env = { [keyEnv]: 'test-key', [responsesBaseUrlEnv]: url };
    const problem = workerProviderProblem('responses', env);
    assert.ok(problem?.includes(responsesBaseUrlEnv));
    assert.doesNotMatch(problem!, /secret/);
    assert.throws(() => applyWorkerProvider('responses', ['app-server'], env, true), /HTTPS API base URL/);
  }
  const args = ['app-server'];
  const env = { [keyEnv]: 'test-key', [responsesBaseUrlEnv]: ' https://example.test/v1/ ' };
  assert.equal(workerProviderProblem('responses', env), undefined);
  applyWorkerProvider('responses', args, env, true);
  assert.match(args.join(' '), /base_url="https:\/\/example\.test\/v1"/);
  assert.equal(env[responsesBaseUrlEnv], undefined);
});
