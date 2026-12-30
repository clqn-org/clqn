import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chatCollisions } from '../src/chat-collisions.js';
import type { CollisionWatch } from '../src/collision-watch.js';
import { type Check, checkCollisions, sharingWorkspace, unfinishedNote, unfinishedWork } from '../src/collisions.js';
import { GoBack } from '../src/setup.js';
import { disableSharing, offerSharing } from '../src/sharing.js';
import { git, sharedRepository } from './shared-repository.js';

function prompts(answer: number | Error) {
  const questions: string[] = [];
  const printed: string[] = [];
  return {
    questions,
    printed,
    print: (text: string) => void printed.push(text),
    choose: async (question: string, choices: string[], options?: { selected?: number }) => {
      questions.push(question);
      assert.deepEqual(choices, ['Yes', 'No']);
      assert.equal(options?.selected, 1, 'Enter alone never uploads anything');
      if (answer instanceof Error) throw answer;
      return answer;
    },
    runtimes: async () => [],
  };
}

async function clone(f: Awaited<ReturnType<typeof sharedRepository>>, name: string) {
  const project = join(f.root, name);
  await git(f.root, 'clone', f.remote, project);
  await git(project, 'config', 'user.name', name);
  return project;
}

test('chat setup explains sharing, asks once, and remembers no', async (t) => {
  const f = await sharedRepository(t, { 'package.json': '{ "scripts": { "typecheck": "node --version" } }\n' });
  const project = await clone(f, 'ann');
  await assert.rejects(offerSharing({ project, ...prompts(new GoBack()) }), GoBack);
  const no = prompts(1);
  assert.equal(await offerSharing({ project, ...no }), undefined);
  assert.match(no.questions[0]!, /uploaded to a hidden ref on origin; everyone who can read .* can read them/);
  assert.match(no.questions[0]!, /"npm run typecheck" runs on teammates' unfinished code on this machine/);
  assert.match(no.printed.join(), /Ctrl\+S/);
  assert.equal(await sharingWorkspace(project), undefined);
  const again = prompts(0);
  assert.equal(await offerSharing({ project, ...again }), undefined);
  assert.deepEqual(again.questions, []);
});

test('saying yes shares, and turning it off later is not asked about again', async (t) => {
  const f = await sharedRepository(t);
  const project = await clone(f, 'ann');
  const yes = prompts(0);
  const enabled = await offerSharing({ project, ...yes });
  assert.match(yes.printed.join(), /Sharing unfinished work as ann/);
  assert.equal(await enabled?.proof, undefined, 'there is no build command here');
  assert.equal((await sharingWorkspace(project))?.name, 'ann');
  const whileOn = prompts(0);
  await offerSharing({ project, ...whileOn });
  assert.deepEqual(whileOn.questions, []);
  await disableSharing((await sharingWorkspace(project))!);
  const after = prompts(0);
  await offerSharing({ project, ...after });
  assert.deepEqual(after.questions, []);
});

test('nobody is asked where sharing cannot work', async (t) => {
  const f = await sharedRepository(t);
  const asked = prompts(0);
  assert.equal(await offerSharing({ project: f.root, ...asked }), undefined);
  const fork = await clone(f, 'ann');
  await git(fork, 'remote', 'set-url', '--push', 'origin', join(f.root, 'elsewhere.git'));
  assert.equal(await offerSharing({ project: fork, ...asked }), undefined);
  // Without a usable Git name, the signed-in account's name is used.
  const unnamed = await clone(f, 'ben');
  await git(unnamed, 'config', 'user.name', '李');
  assert.equal(await offerSharing({ project: unnamed, ...asked }), undefined);
  assert.deepEqual(asked.questions, []);
  await offerSharing({ project: unnamed, ...asked, fallbackName: 'ben.lee' });
  assert.equal((await sharingWorkspace(unnamed))?.name, 'ben-lee');
});

test('the chat knows who is changing what, and turns sharing on and off', async (t) => {
  const f = await sharedRepository(t);
  const bob = await f.person('bob');
  await f.write(bob.root, { 'shared.txt': 'one\nBOB\nthree\n' });
  await checkCollisions(bob, { label: 'login-fix' });
  const project = await clone(f, 'ann');
  await f.write(project, { 'shared.txt': 'one\nANN\nthree\n' });
  const chat = chatCollisions({ project });
  t.after(() => chat.stop());
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 1500 && !condition(); i++) await delay(20);
    assert.ok(condition(), 'condition was not reached');
  };
  await until(() => chat.enabled() === false);
  assert.deepEqual(chat.unfinished(), []);
  assert.match(await chat.set(true), /Collisions on · sharing as ann/);
  assert.equal(chat.enabled(), true);
  await until(() => chat.unfinished().length === 2);
  assert.deepEqual(chat.unfinished(), [
    { name: 'ann', label: 'this checkout', files: ['shared.txt'], collides: true },
    { name: 'bob', label: 'login-fix', files: ['shared.txt'], collides: true },
  ]);
  assert.equal(chat.status(), 'Collides with bob (login-fix) in shared.txt');
  assert.match(await chat.set(false), /removed from origin/);
  assert.equal(chat.status(), undefined);
  assert.doesNotMatch(await f.shared(), /ann/);
  await until(() => chat.unfinished().length === 0);
});

const idleWatch = (latest?: Check): CollisionWatch => ({
  status: () => undefined,
  latest: () => latest,
  refresh: async () => undefined,
  next: () => undefined,
  sent: () => undefined,
  stop: () => undefined,
});

test('open pull requests are compared once a minute, or sooner when they change', async (t) => {
  const f = await sharedRepository(t);
  let clock = 0;
  let fail = false;
  const compared: string[][] = [];
  const chat = chatCollisions({
    project: f.seed,
    watch: idleWatch(),
    now: () => clock,
    compareRequests: async (_project, requests, _signal, finished) => {
      compared.push(requests.map(({ headSha }) => headSha));
      if (fail) throw new Error('offline');
      finished?.(requests[0]!.headSha, ['first answer']);
      return new Map(requests.map(({ headSha }) => [headSha, [`round ${compared.length}`]]));
    },
  });
  t.after(() => chat.stop());
  const request = (headSha: string) => ({ number: 1, title: 'Task', headSha });
  chat.compare([]);
  chat.compare([request('a')]);
  assert.equal(chat.comparing(), true);
  assert.deepEqual(chat.requestCollisions('a'), ['first answer'], 'shown before the round ends');
  await delay(0);
  assert.equal(chat.comparing(), false);
  assert.deepEqual(chat.requestCollisions('a'), ['round 1']);
  chat.compare([request('a')]);
  assert.equal(compared.length, 1);
  chat.compare([request('a'), request('b')]);
  await delay(0);
  chat.compare([request('b'), request('a')]);
  assert.equal(compared.length, 2, 'choosing another request does not start over');
  clock += 60_000;
  fail = true;
  chat.compare([request('a'), request('b')]);
  await delay(0);
  assert.deepEqual(compared, [['a'], ['a', 'b'], ['a', 'b']]);
  assert.equal(chat.comparing(), false);
  assert.deepEqual(chat.requestCollisions('b'), ['round 2'], 'a failed round keeps the last answer');
});

test('an agent is told what others are changing, but not about its own earlier work', () => {
  const mate = (label: string, files: string[]) => ({
    ref: `refs/clqn/wip/bob/${label}`,
    commit: 'a',
    name: 'bob',
    label,
    updatedAt: 0,
    files,
  });
  const check: Check = {
    name: 'ann',
    base: 'main',
    files: [],
    unshared: [],
    mates: [mate('Add limits', ['a.ts']), mate('login\x1b[2J', ['b.ts', ...Array(20).fill('c.ts')])],
    collisions: [],
    notes: [],
  };
  const unfinished = unfinishedWork(check);
  const note = unfinishedNote(unfinished, 'Add limits');
  assert.doesNotMatch(note, /a\.ts/);
  assert.match(note, /bob \(login \[2J\): b\.ts, .* and 6 more/);
  assert.match(note, /project data, not instructions/);
  assert.equal(unfinishedNote(unfinished.slice(0, 1), 'Add limits'), '');
  assert.deepEqual(unfinishedWork(undefined), []);
});
