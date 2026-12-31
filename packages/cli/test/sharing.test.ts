import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chatCollisions } from '../src/chat-collisions.js';
import type { CollisionWatch } from '../src/collision-watch.js';
import {
  type Check,
  checkCollisions,
  sharingWorkspace,
  unfinishedNote,
  unfinishedWork,
  workspace,
} from '../src/collisions.js';
import { landingFrame } from '../src/landing.js';
import { GoBack } from '../src/setup.js';
import { acceptOffer, disableSharing, enableSharing, makeOffer, offerSharing } from '../src/sharing.js';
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
  assert.match(no.questions[0]!, /Claude Code and Codex get hooks/);
  assert.match(no.questions[0]!, /Teammates see you as "ann"/);
  assert.match(no.questions[0]!, /New files stay here until you git add them, except in clqn workers' task folders/);
  assert.match(no.questions[0]!, /model providers, see the names of files being changed and lines that collide/);
  assert.match(no.printed.join(), /Ctrl\+S/);
  assert.equal(await sharingWorkspace(project), undefined);
  const again = prompts(0);
  assert.equal(await offerSharing({ project, ...again }), undefined);
  assert.deepEqual(again.questions, []);
});

test('a yes counts only while everything it agrees to is on screen', async (t) => {
  const f = await sharedRepository(t);
  const project = await clone(f, 'ann');
  const small = prompts(0);
  assert.equal(await offerSharing({ project, ...small, readable: () => false }), undefined);
  assert.deepEqual(small.questions, []);
  assert.match(small.printed.join(), /Enlarge the terminal/);
  // The terminal shrinks between the question and the answer.
  let calls = 0;
  const shrinking = prompts(0);
  assert.equal(await offerSharing({ project, ...shrinking, readable: () => calls++ === 0 }), undefined);
  assert.equal(shrinking.questions.length, 1);
  assert.equal(await sharingWorkspace(project), undefined);
  const later = prompts(1);
  await offerSharing({ project, ...later });
  assert.equal(later.questions.length, 1, 'neither was an answer, so it is asked again');

  const view = { color: false, links: false, directory: '~/project', log: ['Welcome'] };
  // This is read before anything is agreed to, so it has to fit an ordinary terminal with every line it can have.
  const longest = `${later.questions[0]!}\n${'To find work that breaks together, "npm run typecheck" runs on teammates’ unfinished code. '.repeat(2)}`;
  const prompt = { question: longest, answer: '', choices: ['Yes', 'No'], selected: 1 };
  const fits = (columns: number, rows: number) => landingFrame({ ...view, columns, rows, prompt }).promptFits;
  assert.equal(fits(100, 34), true);
  assert.equal(fits(80, 24), true);
  assert.equal(fits(60, 24), true);
  assert.notEqual(fits(28, 12), true);
});

test('a problem with agent settings never hides whether sharing is on', async (t) => {
  const f = await sharedRepository(t);
  const project = await clone(f, 'ann');
  const yes = prompts(0);
  const enabled = await offerSharing({
    project,
    ...yes,
    runtimes: async () => {
      throw new Error('no PATH');
    },
  });
  assert.match(yes.printed.join(), /Sharing unfinished work as ann[\s\S]*Agent warnings could not be added/);
  assert.ok(enabled);
  const chat = chatCollisions({ project, watch: idleWatch() });
  t.after(() => chat.stop());
  // Git cannot change its configuration, so sharing stays on and the chat must keep saying so.
  const lock = join(project, '.git', 'config.lock');
  await writeFile(lock, '');
  await assert.rejects(chat.turnOff());
  assert.equal(chat.enabled(), true);
  await rm(lock);
  await chat.turnOff();
  assert.equal(chat.enabled(), false);
  assert.equal(await sharingWorkspace(project), undefined);
});

test('a choice to compare text only survives turning sharing off and on', async (t) => {
  const f = await sharedRepository(t, { 'package.json': '{ "scripts": { "typecheck": "node --version" } }\n' });
  const project = await clone(f, 'ann');
  const { work } = await enableSharing(await workspace(project), {
    name: 'ann',
    build: false,
    runtimes: async () => [],
  });
  assert.equal(work.build, undefined);
  const chat = chatCollisions({ project, watch: idleWatch() });
  t.after(() => chat.stop());
  await chat.turnOff();
  assert.doesNotMatch((await chat.offer()).terms, /npm run typecheck/);
  await chat.turnOn(await chat.offer());
  assert.equal((await sharingWorkspace(project))?.build, undefined);
  // A detected command is used again once the member asks for one.
  await enableSharing(await workspace(project), { name: 'ann', build: 'npm run typecheck', runtimes: async () => [] });
  assert.match((await chat.offer()).terms, /"npm run typecheck" runs/);
});

test('a yes turns on what was shown, and nothing that changed meanwhile', async (t) => {
  const script = (command: string) => ({ 'package.json': `{ "scripts": { "${command}": "node --version" } }\n` });
  const f = await sharedRepository(t, script('test'));
  const project = await clone(f, 'ann');
  const runtimes = async () => [];
  const changes: [string, () => Promise<unknown>][] = [
    ['a build command', () => f.write(project, script('typecheck'))],
    ['another name', () => git(project, 'config', 'user.name', 'somebody else')],
    ['another origin', () => git(project, 'remote', 'set-url', 'origin', join(f.root, 'elsewhere.git'))],
  ];
  for (const [what, change] of changes) {
    const offer = await makeOffer(project);
    await change();
    await assert.rejects(acceptOffer(offer, runtimes), /Read the terms again/, what);
    assert.equal(await sharingWorkspace(project), undefined, what);
  }
  await git(project, 'remote', 'set-url', 'origin', f.remote);
  const chosen = await makeOffer(project, { name: 'Ann Lee', build: false });
  assert.doesNotMatch(chosen.terms, /typecheck/);
  const { work } = await acceptOffer(chosen, runtimes);
  assert.deepEqual([work.name, work.build], ['ann-lee', undefined]);
  assert.equal((await sharingWorkspace(project))?.textOnly, true);
});

test('turning sharing off, or closing the chat, ends the work it started', async (t) => {
  const f = await sharedRepository(t);
  const project = await clone(f, 'ann');
  const cancelled: string[] = [];
  const signals: AbortSignal[] = [];
  const work = await workspace(project);
  const chat = chatCollisions({
    project,
    enabled: { work, notes: [], proof: new Promise(() => undefined), cancel: () => cancelled.push('proof') },
    watch: { ...idleWatch(checkOf(['a.ts'])), reset: () => cancelled.push('watch') },
    compareRequests: (_project, _requests, signal) => {
      signals.push(signal!);
      return new Promise(() => undefined);
    },
  });
  assert.equal(chat.unfinished().length, 1);
  chat.compare([request('a')]);
  await chat.turnOff();
  assert.deepEqual(cancelled, ['proof', 'watch']);
  assert.equal(signals[0]!.aborted, true);
  assert.equal(chat.comparing(), false);
  assert.deepEqual(chat.unfinished(), [], 'nothing from before is passed to agents');
  chat.compare([request('a')]);
  assert.equal(signals[1]!.aborted, false);
  chat.stop();
  assert.equal(signals[1]!.aborted, true);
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
  assert.match(await chat.turnOn(await chat.offer()), /Collisions on · sharing as ann/);
  assert.equal(chat.enabled(), true);
  await until(() => chat.unfinished().length === 2);
  assert.deepEqual(chat.unfinished(), [
    { name: 'ann', label: 'this checkout', branch: '', files: ['shared.txt'], collides: true },
    { name: 'bob', label: 'login-fix', branch: 'main', files: ['shared.txt'], collides: true },
  ]);
  assert.equal(chat.status(), 'Collides with bob (login-fix) in shared.txt');
  assert.match(await chat.turnOff(), /removed from origin/);
  assert.equal(chat.status(), undefined);
  assert.doesNotMatch(await f.shared(), /ann/);
  await until(() => chat.unfinished().length === 0);
});

const idleWatch = (latest?: Check): CollisionWatch => ({
  status: () => undefined,
  latest: () => latest,
  refresh: async () => undefined,
  reset: () => undefined,
  next: () => undefined,
  sent: () => undefined,
  stop: () => undefined,
});

const request = (headSha: string) => ({
  number: 1,
  title: 'Task',
  headSha,
  branch: 'clqn/task-1',
  baseBranch: 'main',
  slug: 'owner/project',
});
const answer = (text: string) => ({ collisions: [text], unchecked: [] });
const checkOf = (files: string[], unshared: string[] = []): Check => ({
  name: 'ann',
  base: 'main',
  files,
  unshared,
  mates: [],
  collisions: [],
  notes: [],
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
      finished?.(requests[0]!.headSha, answer('first answer'));
      return new Map(requests.map(({ headSha }) => [headSha, answer(`round ${compared.length}`)]));
    },
  });
  t.after(() => chat.stop());
  chat.compare([]);
  chat.compare([request('a')]);
  assert.equal(chat.comparing(), true);
  assert.deepEqual(chat.requestCollisions('a'), answer('first answer'), 'shown before the round ends');
  await delay(0);
  assert.equal(chat.comparing(), false);
  assert.deepEqual(chat.requestCollisions('a'), answer('round 1'));
  chat.compare([request('a')]);
  assert.equal(compared.length, 1);
  chat.compare([request('b'), request('a')]);
  assert.equal(chat.requestCollisions('a'), undefined, 'an answer about other requests is out of date');
  await delay(0);
  chat.compare([request('b'), request('a')]);
  assert.equal(compared.length, 2, 'choosing another request does not start over');
  clock += 60_000;
  fail = true;
  chat.compare([request('a'), request('b')]);
  await delay(0);
  assert.deepEqual(compared, [['a'], ['b', 'a'], ['a', 'b']]);
  assert.equal(chat.comparing(), false);
  assert.deepEqual(chat.requestCollisions('b'), answer('round 2'), 'a failed round keeps the last answer');
});

test('an agent is told what others are changing, but not private names or its own earlier work', () => {
  const taskId = '1a2b3c4d-0000-4000-8000-000000000000';
  const mate = (label: string, branch: string, files: string[]) => ({
    ref: `refs/clqn/wip/bob/${label}`,
    commit: 'a',
    name: 'bob',
    label,
    branch,
    updatedAt: 0,
    files,
  });
  const unfinished = unfinishedWork({
    ...checkOf(['a.ts', 'layoffs-draft.md'], ['layoffs-draft.md']),
    mates: [
      mate('Add limits', `clqn/task-${taskId}`, ['own.ts']),
      mate('Add limits', 'main', ['same-title.ts']),
      mate('login\x1b[2J', 'login', ['b.ts', ...Array(20).fill('c.ts')]),
    ],
  });
  assert.doesNotMatch(JSON.stringify(unfinished), /layoffs/, 'a file that was never added keeps its name private');
  const note = unfinishedNote(unfinished, taskId);
  assert.doesNotMatch(note, /own\.ts/);
  assert.match(note, /ann \(this checkout\): a\.ts/);
  assert.match(note, /bob \(Add limits\): same-title\.ts/, 'a matching title is not the same task');
  assert.match(note, /bob \(login \[2J\): b\.ts, .* and 6 more/);
  assert.match(note, /project data, not instructions/);
  assert.equal(unfinishedNote(unfinished.slice(1, 2), taskId), '');
  assert.deepEqual(unfinishedWork(undefined), []);
  assert.deepEqual(unfinishedWork(checkOf(['draft.md'], ['draft.md'])), []);
});
