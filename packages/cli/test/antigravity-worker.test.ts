import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { antigravityCommand, antigravitySession } from '../src/antigravity-worker.js';

test('Antigravity isolates sign-in and tools and rejects executable worktree customizations', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'clqn-antigravity-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const project = join(directory, 'project');
  await mkdir(project);
  const config = join(directory, 'config');
  const previous = process.env.CLQN_CONFIG_DIR;
  process.env.CLQN_CONFIG_DIR = config;
  t.after(() => {
    if (previous === undefined) delete process.env.CLQN_CONFIG_DIR;
    else process.env.CLQN_CONFIG_DIR = previous;
  });

  const off = await antigravityCommand(project, 'off');
  assert.equal(off.env.HOME, join(config, 'antigravity'));
  assert.equal(off.env.USERPROFILE, off.env.HOME);
  assert.doesNotMatch(await readFile(join(off.env.HOME!, '.gemini/config/agents/clqn-off.md'), 'utf8'), /run_command/);
  const offSettings = JSON.parse(off.args[1]!);
  assert.ok(offSettings.permissions.deny.includes('command(*)'));
  assert.equal(offSettings.allowNonWorkspaceAccess, false);

  const sandboxed = await antigravityCommand(project, 'sandboxed');
  assert.ok(sandboxed.args.includes('--sandbox'));
  assert.equal(JSON.parse(sandboxed.args[1]!).toolPermission, 'proceed-in-sandbox');
  const unrestricted = await antigravityCommand(project, 'unrestricted');
  assert.ok(!unrestricted.args.includes('--sandbox'));
  assert.equal(JSON.parse(unrestricted.args[1]!).toolPermission, 'always-proceed');

  await mkdir(join(project, '.agents'));
  await writeFile(join(project, '.agents', 'mcp_config.json'), '{}');
  await assert.rejects(antigravityCommand(project, 'sandboxed'), /executable customizations/);
});

function fixture() {
  const sent: Record<string, unknown>[] = [];
  const errors: string[] = [];
  let idle = 0;
  const model = 'gemini-4-neon';
  const session = antigravitySession(
    { cwd: '/approved-worktree', model, mcp: { command: '/node', args: ['clqn', 'mcp'] } },
    (message) => sent.push(message as Record<string, unknown>),
    () => idle++,
    (error) => errors.push(error),
  );
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const reply = async (method: string, result: object) => {
    const request = sent.at(-1)!;
    assert.equal(request.method, method);
    session.event({ id: request.id, result });
    await tick();
    return request.params;
  };
  const handshake = async () => {
    session.start('Do the approved task');
    await reply('initialize', { protocolVersion: 1 });
    const params = await reply('session/new', { sessionId: 'worker-session' });
    assert.deepEqual(params, {
      cwd: '/approved-worktree',
      mcpServers: [{ name: 'clqn', command: '/node', args: ['clqn', 'mcp'], env: [] }],
    });
    await reply('session/set_config_option', { configOptions: [{ id: 'mode', currentValue: 'accept-edits' }] });
  };
  const output = (text: string) =>
    session.event({
      method: 'session/update',
      params: {
        sessionId: 'worker-session',
        update: { sessionUpdate: 'agent_message_chunk', content: { text } },
      },
    });
  return { sent, errors, session, model, handshake, reply, output, idle: () => idle };
}

test('Antigravity pins the approved model, refuses permission escalation, and reuses the session for a follow-up', async () => {
  const f = fixture();
  await f.handshake();
  await f.reply('session/set_config_option', { configOptions: [{ id: 'model', currentValue: f.model }] });
  const initial = f.sent.at(-1)!;
  assert.equal(initial.method, 'session/prompt');
  assert.equal(await f.session.send('This will be retried after the turn'), false);
  f.session.event({ id: 'remote-approval', method: 'session/request_permission' });
  assert.deepEqual(f.sent.pop(), {
    jsonrpc: '2.0',
    id: 'remote-approval',
    result: { outcome: { outcome: 'cancelled' } },
  });
  f.output('Original');
  await f.reply('session/prompt', {
    stopReason: 'end_turn',
    usage: { inputTokens: 2, outputTokens: 4, cachedReadTokens: 5 },
  });
  assert.equal(await f.session.send('Follow up'), true);
  f.output('Final');
  const params = await f.reply('session/prompt', {
    stopReason: 'end_turn',
    usage: { inputTokens: 4, outputTokens: 1, cachedWriteTokens: 3 },
  });
  assert.deepEqual(params, { sessionId: 'worker-session', prompt: [{ type: 'text', text: 'Follow up' }] });
  assert.deepEqual(f.session.output, { tokens: 14, text: 'Final' });
  assert.equal(f.idle(), 2);
  assert.deepEqual(f.errors, []);
  f.session.close();
});

test('Antigravity rejects a model mismatch before sending task text', async () => {
  const f = fixture();
  await f.handshake();
  await f.reply('session/set_config_option', { configOptions: [{ id: 'model', currentValue: 'another-model' }] });
  assert.deepEqual(f.errors, ['Antigravity did not apply the approved model']);
  assert.ok(f.sent.every(({ method }) => method !== 'session/prompt'));
  f.session.close();
});
