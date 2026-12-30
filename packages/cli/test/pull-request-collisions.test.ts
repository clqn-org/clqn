import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { checkCollisions, turnSharingOff } from '../src/collisions.js';
import { comparePullRequests } from '../src/pull-request-collisions.js';
import { exists, git, sharedRepository } from './shared-repository.js';

type Repository = Awaited<ReturnType<typeof sharedRepository>>;

// Publishes a task branch from the base branch, as a worker does, without touching the seed's own work.
async function pullRequest(f: Repository, number: number, title: string, changes: Record<string, string>) {
  await git(f.seed, 'switch', '--quiet', '--detach', 'origin/main');
  await f.write(f.seed, changes);
  await git(f.seed, 'add', '.');
  await git(f.seed, 'commit', '-m', title);
  await git(f.seed, 'push', 'origin', `HEAD:refs/heads/clqn/task-${number}`);
  return { number, title, headSha: await git(f.seed, 'rev-parse', 'HEAD') };
}

const project = {
  'greet.mjs': 'export const greet = (name) => "Hello " + name;\n',
  'check.mjs':
    'import { readdirSync } from "node:fs";\nfor (const file of readdirSync(".")) if (file.startsWith("use-")) await import("./" + file);\n',
};
const signature = { 'greet.mjs': 'export const greet = ({ name }) => "Hello " + name;\n' };
const caller = {
  'use-bob.mjs':
    'import { greet } from "./greet.mjs";\nif (greet("Bob") !== "Hello Bob") throw new Error("Bob: greet changed");\n',
};

test('pull requests that pass alone but break each other are found before either is merged', async (t) => {
  const f = await sharedRepository(t, project);
  const leader = await f.person('leader', 'node check.mjs');
  const first = await pullRequest(f, 1, 'Pass greet an object', signature);
  const second = await pullRequest(f, 2, 'Greet Bob', caller);
  const third = await pullRequest(f, 3, 'Shout', { 'greet.mjs': 'export const greet = (name) => "HELLO " + name;\n' });
  const fourth = await pullRequest(f, 4, 'Unrelated', { 'notes.txt': 'notes\n' });
  const order: string[] = [];
  const result = await comparePullRequests(leader.root, [first, second, third, fourth], undefined, (headSha) =>
    order.push(headSha),
  );
  assert.deepEqual(order, [...result.keys()], 'each is reported as soon as it is known');
  assert.deepEqual(result.get(first.headSha), [
    'Breaks the build with #2 Greet Bob: Error: Bob: greet changed',
    'Conflicts with #3 Shout in greet.mjs',
  ]);
  assert.match(result.get(second.headSha)?.[0] ?? '', /^Breaks the build with #1 Pass greet an object/);
  assert.deepEqual(result.get(fourth.headSha), []);
  assert.equal(await git(leader.root, 'status', '--porcelain=v1'), '');
});

test('a pull request is compared with unfinished work, except the snapshot it was made from', async (t) => {
  const f = await sharedRepository(t);
  const leader = await f.person('leader');
  const bob = await f.person('bob');
  const change = { 'shared.txt': 'one\nTASK\nthree\n' };
  const request = await pullRequest(f, 1, 'Reword the middle', change);
  await f.write(bob.root, { 'shared.txt': 'one\nBOB\nthree\n' });
  await checkCollisions(bob, { label: 'login-fix' });
  // The worker's last snapshot, taken before a review changed its pull request.
  await f.write(leader.root, { 'shared.txt': 'one\nEARLIER\nthree\n' });
  await checkCollisions({ ...leader }, { label: 'Reword the middle' });
  const result = await comparePullRequests(leader.root, [request]);
  assert.deepEqual(result.get(request.headSha), ['Conflicts with bob (login-fix), unfinished in shared.txt']);
});

test('without sharing, pull requests are compared as text and nothing is built', async (t) => {
  const f = await sharedRepository(t, project);
  const leader = await f.person('leader', 'node check.mjs');
  await turnSharingOff(leader);
  const first = await pullRequest(f, 1, 'Pass greet an object', signature);
  const second = await pullRequest(f, 2, 'Greet Bob', caller);
  const third = await pullRequest(f, 3, 'Shout', { 'greet.mjs': 'export const greet = (name) => "HELLO " + name;\n' });
  const result = await comparePullRequests(leader.root, [first, second, third]);
  assert.deepEqual(result.get(first.headSha), ['Conflicts with #3 Shout in greet.mjs']);
  assert.deepEqual(result.get(second.headSha), []);
  assert.equal(await exists(join(leader.commonDir, 'clqn', 'builds.json')), false);
});

test('a pull request that changes build settings is never built, whichever one is selected', async (t) => {
  const f = await sharedRepository(t, project);
  const leader = await f.person('leader', 'node check.mjs');
  const first = await pullRequest(f, 1, 'Pass greet an object', { ...signature, 'package.json': '{}\n' });
  const second = await pullRequest(f, 2, 'Greet Bob', caller);
  const result = await comparePullRequests(leader.root, [first, second]);
  assert.deepEqual([...result.values()], [[], []]);
  assert.equal(await exists(join(leader.commonDir, 'clqn', 'builds.json')), false);
});
