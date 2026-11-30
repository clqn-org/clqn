import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { WorkerCommands } from '@clqn/shared';
import { configDirectory, writePrivateFile, writePrivateJson } from './config.js';
import { stripWorkerProviderKeys } from './worker-providers.js';

type Json = Record<string, unknown>;
type Write = (value: object) => void;
const object = (value: unknown): Json => (value && typeof value === 'object' ? (value as Json) : {});
const string = (value: unknown) => (typeof value === 'string' ? value : undefined);
const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0);
const homeDirectory = () => resolve(configDirectory(), 'antigravity');
const connectionFile = () => resolve(homeDirectory(), 'connected.json');

export function antigravityAccountProblem() {
  if (!existsSync(connectionFile())) return 'Run clqn agent login antigravity';
}

function rejectCustomizations(directory: string, paths: string[]) {
  for (const path of paths) {
    try {
      lstatSync(resolve(directory, path));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    throw new Error(`Antigravity worker cannot load executable customizations from ${path}`);
  }
}

function antigravityEnvironment(): NodeJS.ProcessEnv {
  const home = homeDirectory();
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: resolve(home, '.config'),
    XDG_DATA_HOME: resolve(home, '.local', 'share'),
    XDG_CACHE_HOME: resolve(home, '.cache'),
  };
  stripWorkerProviderKeys(env);
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  delete env.GOOGLE_GEMINI_BASE_URL;
  return env;
}

export async function signInAntigravity() {
  const env = antigravityEnvironment();
  await new Promise<void>((resolve, reject) => {
    const child = spawn('agy', ['acp', '--login'], { cwd: homeDirectory(), env, stdio: 'inherit' });
    child.once('error', (error: NodeJS.ErrnoException) =>
      reject(error.code === 'ENOENT' ? new Error('Install Antigravity CLI and make sure agy is on PATH') : error),
    );
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Antigravity sign-in did not complete'));
    });
  });
  await writePrivateJson(connectionFile(), true);
}

export async function antigravityCommand(project: string, commands: WorkerCommands) {
  const workspace = realpathSync(project);
  const home = homeDirectory();
  // ACP loads these before sending permission requests, including with default customizations disabled.
  rejectCustomizations(workspace, [
    '.agents/hooks.json',
    '.agents/mcp_config.json',
    '.agents/plugins',
    '.agents/settings.json',
    '.agents/agents/clqn-off.md',
    '.agents/agents/clqn-sandboxed.md',
    '.agents/agents/clqn-unrestricted.md',
  ]);
  rejectCustomizations(home, ['.gemini/config/hooks.json', '.gemini/config/mcp_config.json', '.gemini/config/plugins']);
  const sandboxed = commands === 'sandboxed';
  const name = `clqn-${commands}`;
  const permissions = {
    allow: ['mcp(clqn/*)'],
    ask: [],
    deny: ['read_url(*)', 'execute_url(*)', ...(commands === 'off' ? ['command(*)'] : [])],
  };
  const settings = {
    agentMode: 'accept-edits',
    allowNonWorkspaceAccess: false,
    enableTerminalSandbox: sandboxed,
    toolPermission: sandboxed ? 'proceed-in-sandbox' : commands === 'off' ? 'request-review' : 'always-proceed',
    permissions,
    disableSlashCommands: true,
  };
  // Both ACP and its launch flags use this scope. Keep the persistent profile invariant across simultaneous workers.
  // The session-only options below apply each member's command mode to their individual worker.
  await writePrivateJson(resolve(home, '.gemini', 'antigravity-cli', 'settings.json'), {
    ...settings,
    enableTerminalSandbox: true,
    toolPermission: 'proceed-in-sandbox',
    permissions: { ...permissions, deny: ['read_url(*)', 'execute_url(*)'] },
  });
  const tools = ['read_file', 'edit_file', 'write_file', ...(commands === 'off' ? [] : ['run_command', 'manage_task'])];
  await writePrivateFile(
    resolve(home, '.gemini', 'config', 'agents', `${name}.md`),
    [
      '---',
      `name: ${name}`,
      'description: Work on the approved clqn task',
      'tools:',
      ...tools.map((tool) => `  - ${tool}`),
      '---',
      'Scope your work to the approved task and its workspace.',
      '',
    ].join('\n'),
  );
  const env = antigravityEnvironment();
  return {
    env,
    args: [
      '--settings',
      JSON.stringify({ ...settings, trustedWorkspaces: [workspace] }),
      'acp',
      '--include-default-customizations=false',
      '--disable-telemetry',
      '--agent',
      name,
      ...(sandboxed ? ['--sandbox'] : []),
    ],
  };
}

function currentOption(result: Json, option: string) {
  if (!Array.isArray(result.configOptions)) return undefined;
  return result.configOptions.map(object).find(({ id }) => id === option)?.currentValue;
}

export function antigravitySession(
  options: { cwd: string; model: string; mcp?: { command: string; args: string[] } | undefined },
  write: Write,
  idle: () => void,
  fail: (message: string) => void,
) {
  const output: { tokens: number; text?: string } = { tokens: 0 };
  let id = 0;
  let sessionId: string | undefined;
  let busy = true;
  let text = '';
  const requests = new Map<
    number,
    { done: (value: Json) => void; reject: (error: Error) => void; timer?: NodeJS.Timeout }
  >();

  function request(method: string, params: Json) {
    return new Promise<Json>((done, reject) => {
      const requestId = ++id;
      const timer =
        method === 'session/prompt'
          ? undefined
          : setTimeout(() => {
              requests.delete(requestId);
              reject(new Error(`Antigravity did not answer ${method}`));
            }, 15_000).unref();
      requests.set(requestId, { done, reject, ...(timer ? { timer } : {}) });
      write({ jsonrpc: '2.0', id: requestId, method, params });
    });
  }

  function turn(prompt: string) {
    busy = true;
    text = '';
    void request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] })
      .then((result) => {
        const usage = object(result.usage);
        output.tokens = Math.min(
          Number.MAX_SAFE_INTEGER,
          output.tokens + count(usage.inputTokens) + count(usage.outputTokens) + count(usage.cachedWriteTokens),
        );
        if (text.trim()) output.text = text.trim();
        if (result.stopReason !== 'end_turn')
          throw new Error(`Antigravity stopped: ${string(result.stopReason) ?? 'unknown reason'}`);
        busy = false;
        idle();
      })
      .catch((error: Error) => fail(error.message));
  }

  async function start(prompt: string) {
    const initialized = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'clqn' },
    });
    if (initialized.protocolVersion !== 1) throw new Error('Update Antigravity CLI to use its ACP worker');
    const session = await request('session/new', {
      cwd: options.cwd,
      mcpServers: options.mcp ? [{ name: 'clqn', command: options.mcp.command, args: options.mcp.args, env: [] }] : [],
    });
    sessionId = string(session.sessionId);
    if (!sessionId) throw new Error('Antigravity did not open a session');
    const mode = await request('session/set_config_option', { sessionId, configId: 'mode', value: 'accept-edits' });
    if (currentOption(mode, 'mode') !== 'accept-edits')
      throw new Error('Antigravity did not apply the approved worker mode');
    const model = await request('session/set_config_option', { sessionId, configId: 'model', value: options.model });
    if (currentOption(model, 'model') !== options.model)
      throw new Error('Antigravity did not apply the approved model');
    turn(prompt);
  }

  return {
    start(prompt: string) {
      void start(prompt).catch((error: Error) => fail(error.message));
    },
    async send(prompt: string) {
      if (busy || !sessionId) return false;
      turn(prompt);
      return true;
    },
    event(event: Json) {
      if (event.method === 'session/request_permission') {
        write({ jsonrpc: '2.0', id: event.id, result: { outcome: { outcome: 'cancelled' } } });
      } else if (event.method && event.id !== undefined) {
        write({
          jsonrpc: '2.0',
          id: event.id,
          error: { code: -32601, message: 'clqn only handles permission denials' },
        });
      } else if (typeof event.id === 'number') {
        const request = requests.get(event.id);
        if (!request) return true;
        requests.delete(event.id);
        clearTimeout(request.timer);
        if (event.error) {
          const error = object(event.error);
          const detail = string(error.message) ?? 'Antigravity rejected the request';
          request.reject(
            new Error(
              /authenticat|sign in|log in/i.test(detail)
                ? 'Sign in to Antigravity with clqn agent login antigravity'
                : detail.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').slice(0, 160),
            ),
          );
        } else request.done(object(event.result));
      } else if (event.method === 'session/update') {
        const params = object(event.params);
        const update = object(params.update);
        if (params.sessionId === sessionId && update.sessionUpdate === 'agent_message_chunk')
          text += string(object(update.content).text) ?? '';
      }
      return true;
    },
    busy: () => busy,
    output,
    close() {
      for (const request of requests.values()) {
        clearTimeout(request.timer);
        request.reject(new Error('The Antigravity session closed'));
      }
      requests.clear();
    },
  };
}
