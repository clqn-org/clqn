import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { agentHook, setAgentHooks } from '../src/agent-hooks.js';
import { watchCollisions } from '../src/collision-watch.js';
import { type Check, type Collision, checkCollisions } from '../src/collisions.js';
import { exists, git, sharedRepository } from './shared-repository.js';

test('agent hooks are added beside existing settings, stay out of commits, and are removed cleanly', async (t) => {
  const f = await sharedRepository(t);
  const alice = await f.person('alice');
  const claude = join(alice.root, '.claude', 'settings.local.json');
  const codex = join(alice.root, '.codex', 'hooks.json');
  const own = {
    permissions: { allow: ['Bash(npm test)'] },
    hooks: { PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }] },
  };
  await f.write(alice.root, { '.claude/settings.local.json': JSON.stringify(own) });
  await setAgentHooks(alice, ['claude', 'codex'], true);
  await setAgentHooks(alice, ['claude', 'codex'], true);
  const saved = JSON.parse(await readFile(claude, 'utf8'));
  assert.deepEqual(saved.permissions, own.permissions);
  assert.deepEqual(saved.hooks.PostToolUse[0], own.hooks.PostToolUse[0]);
  assert.equal(saved.hooks.PostToolUse.length, 2, 'running it twice adds it once');
  assert.equal(saved.hooks.PostToolUse[1].hooks[0].command, 'clqn hook claude');
  assert.match(await readFile(codex, 'utf8'), /clqn hook codex/);
  assert.equal(await git(alice.root, 'status', '--porcelain=v1'), '');

  await setAgentHooks(alice, [], false);
  assert.deepEqual(JSON.parse(await readFile(claude, 'utf8')), own);
  assert.equal(await exists(codex), false);
});

test('a committed or unreadable agent settings file is left alone', async (t) => {
  const f = await sharedRepository(t, { '.codex/hooks.json': '{}\n' });
  const alice = await f.person('alice');
  await f.write(alice.root, { '.claude/settings.local.json': '{ broken' });
  const notes = await setAgentHooks(alice, ['claude', 'codex'], true);
  assert.match(notes.join('\n'), /could not read/);
  assert.match(notes.join('\n'), /is committed/);
  assert.equal(await readFile(join(alice.root, '.codex/hooks.json'), 'utf8'), '{}\n');
  assert.equal(await readFile(join(alice.root, '.claude/settings.local.json'), 'utf8'), '{ broken');
});

test('each agent session hears about a collision once, and again if it returns', async (t) => {
  const f = await sharedRepository(t);
  const alice = await f.person('alice');
  const bob = await f.person('bob');
  await f.write(alice.root, { 'shared.txt': 'one\nALICE\nthree\n' });
  await checkCollisions(alice);
  const collide = () => f.write(bob.root, { 'shared.txt': 'one\nBOB\nthree\n' });
  const event = async (session: string) =>
    (await agentHook('claude', JSON.stringify({ session_id: session, cwd: bob.root, hook_event_name: 'PostToolUse' })))
      ?.wake;
  assert.equal(await event('one'), undefined);
  await collide();
  const warned = await event('one');
  assert.match(warned ?? '', /alice \(main\) changed the same lines in shared\.txt/);
  assert.equal(await event('one'), undefined);
  assert.ok(await event('two'), 'another session has not heard yet');
  await f.write(bob.root, { 'shared.txt': 'one\ntwo\nthree\n' });
  assert.equal(await event('one'), undefined);
  await collide();
  assert.ok(await event('one'));

  process.env.CLQN_AGENT_PROFILE = 'worker.json';
  assert.equal(await event('three'), undefined, 'the chat warns its own workers');
  delete process.env.CLQN_AGENT_PROFILE;
  const both = await Promise.all([event('four'), event('four'), event('four')]);
  assert.equal(both.filter(Boolean).length, 1, 'simultaneous edits report once');
  assert.equal(await agentHook('claude', JSON.stringify({ cwd: f.seed })), undefined, 'a clone that is not sharing');
  assert.equal(await agentHook('codex', JSON.stringify({ cwd: f.root })), undefined, 'a folder without Git');
});

test('an event that reaches clqn twice is checked once, and an ended hook blocks nothing', async (t) => {
  const f = await sharedRepository(t);
  const alice = await f.person('alice');
  const bob = await f.person('bob');
  await f.write(alice.root, { 'shared.txt': 'one\nALICE\nthree\n' });
  await checkCollisions(alice);
  await f.write(bob.root, { 'shared.txt': 'one\nBOB\nthree\n' });
  const event = (id: string) => ({ session_id: 's', cwd: bob.root, hook_event_name: 'PostToolUse', tool_use_id: id });
  const hook = (id: string) => agentHook('claude', JSON.stringify(event(id)));
  const state = join(bob.gitDir, 'clqn');
  const id = createHash('sha256')
    .update(JSON.stringify(event('one')))
    .digest('hex')
    .slice(0, 16);
  await f.write(state, { 'hook.lock': `${process.pid} ${id}` });
  assert.equal(await hook('one'), undefined);
  assert.equal(await exists(join(state, 'hook.again')), false, 'the plugin and the app both hearing it is one edit');
  assert.equal(await hook('two'), undefined);
  assert.equal(await exists(join(state, 'hook.again')), true, 'another edit is looked at afterwards');
  await f.write(state, { 'hook.lock': `999999999 ${id}` });
  assert.match((await hook('one'))?.wake ?? '', /alice/);
});

test('a problem in clqn never fails an agent’s edit', async (t) => {
  const f = await sharedRepository(t);
  const bob = await f.person('bob');
  await rm(join(bob.root, '.git', 'refs'), { recursive: true });
  for (const hook_event_name of ['SessionStart', 'PreToolUse', 'PostToolUse'])
    assert.equal(await agentHook('claude', JSON.stringify({ hook_event_name, cwd: bob.root })), undefined);
  assert.equal(await agentHook('claude', 'not json'), undefined);
});

const collision = (file: string): Collision => ({
  kind: 'conflict',
  with: { ref: 'refs/clqn/wip/bob/00000000-00000000', name: 'bob', label: 'main' },
  files: [file],
});
const checked = (...collisions: Collision[]): Check => ({
  name: 'alice',
  base: 'main',
  files: ['a'],
  unshared: [],
  mates: [],
  collisions,
  notes: [],
});

test('settings without clqn’s hooks, and linked ones, are never rewritten', async (t) => {
  const f = await sharedRepository(t, { '.codex/hooks.json': '{}\n' });
  const alice = await f.person('alice');
  const shared = join(f.root, 'dotfiles');
  await mkdir(shared);
  await symlink(shared, join(alice.root, '.claude'), 'junction');
  const compact = '{"model":"opus"}';
  await f.write(shared, { 'settings.local.json': compact });
  const notes = await setAgentHooks(alice, ['claude', 'codex'], true);
  assert.match(notes.join('\n'), /settings\.local\.json is a link/);
  await setAgentHooks(alice, [], false);
  assert.equal(await readFile(join(shared, 'settings.local.json'), 'utf8'), compact);

  const bob = await f.person('bob');
  await f.write(bob.root, { '.claude/settings.local.json': compact });
  await setAgentHooks(bob, [], false);
  assert.equal(await readFile(join(bob.root, '.claude', 'settings.local.json'), 'utf8'), compact);
  assert.equal(await readFile(join(alice.root, '.codex', 'hooks.json'), 'utf8'), '{}\n');
});

test('a watch repeats nothing already delivered and survives failed checks', async (t) => {
  let result: () => Check | undefined = () => checked(collision('a.ts'));
  const watch = watchCollisions({ cwd: '.', check: async () => result() });
  t.after(() => watch.stop());
  await watch.refresh();
  assert.match(watch.next() ?? '', /a\.ts/);
  assert.match(watch.next() ?? '', /a\.ts/, 'offered again until it is delivered');
  watch.sent();
  await watch.refresh();
  assert.equal(watch.next(), undefined);
  assert.equal(watch.status(), 'Collides with bob (main) in a.ts');
  result = () => checked(collision('a.ts'), collision('b.ts'));
  await watch.refresh();
  const second = watch.next() ?? '';
  assert.match(second, /b\.ts/);
  assert.doesNotMatch(second, /a\.ts/);
  watch.sent();
  result = () => {
    throw new Error('offline');
  };
  await watch.refresh();
  assert.equal(watch.next(), undefined);
  assert.equal(watch.status(), '2 collisions · run clqn check');
  result = () => undefined;
  await watch.refresh();
  assert.equal(watch.status(), undefined, 'sharing was turned off');
});

test('a watch stops warning a worker that keeps running into new collisions', async (t) => {
  let index = 0;
  const watch = watchCollisions({ cwd: '.', check: async () => checked(collision(`${index++}.ts`)) });
  t.after(() => watch.stop());
  let warnings = 0;
  for (let attempt = 0; attempt < 10; attempt++) {
    await watch.refresh();
    if (!watch.next()) continue;
    warnings++;
    watch.sent();
  }
  assert.equal(warnings, 5);
});
