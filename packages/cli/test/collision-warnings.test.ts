import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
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
  const event = (session: string) =>
    agentHook(JSON.stringify({ session_id: session, cwd: bob.root, hook_event_name: 'PostToolUse' }));
  assert.equal(await event('one'), undefined);
  await collide();
  const warned = await event('one');
  assert.equal(warned?.event, 'PostToolUse');
  assert.match(warned?.text ?? '', /alice \(main\) changed the same lines in shared\.txt/);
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
  assert.equal(await agentHook(JSON.stringify({ cwd: f.seed })), undefined, 'a clone that is not sharing');
  assert.equal(await agentHook(JSON.stringify({ cwd: f.root })), undefined, 'a folder without Git');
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

test('a watch repeats nothing already delivered and survives failed checks', async (t) => {
  let next: () => Check | undefined = () => checked(collision('a.ts'));
  const watch = watchCollisions({ cwd: '.', check: async () => next() });
  t.after(() => watch.stop());
  assert.match((await watch.next(true)) ?? '', /a\.ts/);
  assert.match((await watch.next(false)) ?? '', /a\.ts/, 'offered again until it is delivered');
  watch.sent();
  assert.equal(await watch.next(true), undefined);
  assert.equal(watch.status(), 'Collides with bob (main) in a.ts');
  next = () => checked(collision('a.ts'), collision('b.ts'));
  const second = await watch.next(true);
  assert.match(second ?? '', /b\.ts/);
  assert.doesNotMatch(second ?? '', /a\.ts/);
  watch.sent();
  next = () => {
    throw new Error('offline');
  };
  assert.equal(await watch.next(true), undefined);
  assert.equal(watch.status(), '2 collisions · run clqn check');
  next = () => undefined;
  assert.equal(await watch.next(true), undefined);
  assert.equal(watch.status(), undefined, 'sharing was turned off');
});

test('a watch stops warning a worker that keeps running into new collisions', async (t) => {
  let index = 0;
  const watch = watchCollisions({ cwd: '.', check: async () => checked(collision(`${index++}.ts`)) });
  t.after(() => watch.stop());
  let warnings = 0;
  for (let attempt = 0; attempt < 10; attempt++)
    if (await watch.next(true)) {
      warnings++;
      watch.sent();
    }
  assert.equal(warnings, 5);
});
