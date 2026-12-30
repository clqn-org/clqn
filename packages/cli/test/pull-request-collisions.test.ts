import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { checkCollisions, sharingWorkspace, turnSharingOff } from '../src/collisions.js';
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
  return {
    number,
    title,
    headSha: await git(f.seed, 'rev-parse', 'HEAD'),
    branch: `clqn/task-${number}`,
    baseBranch: 'main',
    slug: 'owner/project',
  };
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
  assert.deepEqual(result.get(first.headSha)?.collisions, [
    'Breaks the build with #2 Greet Bob: Error: Bob: greet changed',
    'Conflicts with #3 Shout in greet.mjs',
  ]);
  assert.match(result.get(second.headSha)?.collisions[0] ?? '', /^Breaks the build with #1 Pass greet an object/);
  assert.deepEqual(result.get(fourth.headSha), { collisions: [], unchecked: [] });
  assert.equal(await git(leader.root, 'status', '--porcelain=v1'), '');
});

test('a pull request is compared with unfinished work, except the branch it was made from', async (t) => {
  const f = await sharedRepository(t);
  const leader = await f.person('leader');
  const bob = await f.person('bob');
  const request = await pullRequest(f, 1, 'Reword the middle', { 'shared.txt': 'one\nTASK\nthree\n' });
  // The same title as the request, but somebody else's work.
  await f.write(bob.root, { 'shared.txt': 'one\nBOB\nthree\n' });
  await checkCollisions(bob, { label: 'Reword the middle' });
  // The worker's last snapshot, taken before a review changed its pull request.
  const task = join(f.root, 'task');
  await git(leader.root, 'worktree', 'add', '-b', request.branch, task);
  await f.write(task, { 'shared.txt': 'one\nEARLIER\nthree\n' });
  await checkCollisions((await sharingWorkspace(task))!, { label: 'Another title' });
  const result = await comparePullRequests(leader.root, [request]);
  assert.deepEqual(result.get(request.headSha)?.collisions, [
    'Conflicts with bob (Reword the middle), unfinished in shared.txt',
  ]);
});

test('newer work on a pull request’s own branch is compared with the other pull requests', async (t) => {
  const f = await sharedRepository(t);
  const leader = await f.person('leader');
  const first = await pullRequest(f, 1, 'Reword the start', { 'shared.txt': 'FIRST\ntwo\nthree\n' });
  const second = await pullRequest(f, 2, 'Reword the end', { 'shared.txt': 'one\ntwo\nSECOND\n' });
  const third = await pullRequest(f, 3, 'Another start', { 'shared.txt': 'THIRD\ntwo\nthree\n' });
  const task = join(f.root, 'task');
  await git(leader.root, 'fetch', 'origin');
  await git(leader.root, 'worktree', 'add', '--no-track', '-b', first.branch, task, `origin/${first.branch}`);
  const compare = async () => {
    const result = await comparePullRequests(leader.root, [first, second, third]);
    return [second, third].map(({ headSha }) => result.get(headSha)?.collisions);
  };
  // Snapshot times have whole seconds, like commits.
  await delay(1100);
  await f.write(task, { 'shared.txt': 'FIRST\ntwo\nthree\n' });
  await checkCollisions((await sharingWorkspace(task))!, { label: 'Reword the start' });
  const known = 'Conflicts with #1 Reword the start in shared.txt';
  assert.deepEqual(await compare(), [[], [known]], 'the same work as the pull request is not listed twice');
  await f.write(task, { 'shared.txt': 'FIRST\ntwo\nALSO FIRST\n' });
  await checkCollisions((await sharingWorkspace(task))!, { label: 'Reword the start' });
  const added = 'Conflicts with leader (Reword the start), unfinished in shared.txt';
  assert.deepEqual(await compare(), [[added], [known, added]]);
});

test('without sharing, only published text is compared: no builds, no unfinished work, no merge programs', async (t) => {
  const f = await sharedRepository(t, { ...project, '.gitattributes': 'check.mjs merge=custom\n' });
  const bob = await f.person('bob');
  await f.write(bob.root, { 'greet.mjs': 'export const greet = () => "bob";\n' });
  await checkCollisions(bob);
  const leader = await f.person('leader', 'node check.mjs');
  await turnSharingOff(leader);
  const marker = join(f.root, 'driver-ran');
  await git(leader.root, 'config', 'merge.custom.driver', `touch "${marker.replaceAll('\\', '/')}"`);
  // Attributes of this clone alone count too.
  await f.write(leader.root, { '.git/info/attributes': 'greet.mjs merge=custom\n' });
  const first = await pullRequest(f, 1, 'Pass greet an object', signature);
  const second = await pullRequest(f, 2, 'Greet Bob', caller);
  const third = await pullRequest(f, 3, 'Shout', { 'greet.mjs': 'export const greet = (name) => "HELLO " + name;\n' });
  const result = await comparePullRequests(leader.root, [first, second, third]);
  const unchecked = ['builds, while collisions are off'];
  assert.deepEqual(result.get(first.headSha), { collisions: ['Conflicts with #3 Shout in greet.mjs'], unchecked });
  assert.deepEqual(result.get(second.headSha), { collisions: [], unchecked });
  assert.equal(await exists(join(leader.commonDir, 'clqn', 'builds.json')), false);
  assert.equal(await git(leader.root, 'for-each-ref', 'refs/clqn'), '', 'nobody’s unfinished work is fetched');
  assert.equal(await exists(marker), false);
});

test('a pull request that changes build settings is never built, whichever one is selected', async (t) => {
  const f = await sharedRepository(t, project);
  const leader = await f.person('leader', 'node check.mjs');
  const first = await pullRequest(f, 1, 'Pass greet an object', { ...signature, 'package.json': '{}\n' });
  const second = await pullRequest(f, 2, 'Greet Bob', caller);
  const result = await comparePullRequests(leader.root, [first, second]);
  for (const { collisions, unchecked } of result.values()) {
    assert.deepEqual(collisions, []);
    assert.match(unchecked.join(), /#1 brings changed build settings/);
  }
  assert.equal(await exists(join(leader.commonDir, 'clqn', 'builds.json')), false);
});

test('build settings that main has since reverted are not run from older pull requests', async (t) => {
  const f = await sharedRepository(t, { ...project, 'package.json': '{ "private": true }\n' });
  const leader = await f.person('leader', 'node check.mjs');
  const main = async (text: string) => {
    await git(f.seed, 'switch', '--quiet', '--detach', 'origin/main');
    await f.write(f.seed, { 'package.json': text });
    await git(f.seed, 'commit', '-am', 'change build settings');
    await git(f.seed, 'push', 'origin', 'HEAD:main');
  };
  await main('{ "scripts": { "check": "node reverted.mjs" } }\n');
  const first = await pullRequest(f, 1, 'Pass greet an object', signature);
  const second = await pullRequest(f, 2, 'Greet Bob', caller);
  await main('{ "private": true }\n');
  const result = await comparePullRequests(leader.root, [first, second]);
  assert.match(result.get(first.headSha)?.unchecked.join() ?? '', /brings changed build settings/);
  assert.equal(await exists(join(leader.commonDir, 'clqn', 'builds.json')), false);
});

test('gaps in a comparison are reported, not passed off as a clean result', async (t) => {
  const f = await sharedRepository(t);
  const leader = await f.person('leader');
  const first = await pullRequest(f, 1, 'One', { 'one.txt': '1\n' });
  const missing = { ...first, number: 2, headSha: 'd'.repeat(40), branch: 'clqn/task-2' };
  const release = { ...first, number: 3, headSha: 'e'.repeat(40), baseBranch: 'release' };
  const result = await comparePullRequests(leader.root, [first, missing, release]);
  assert.deepEqual(result.get(first.headSha), {
    collisions: [],
    unchecked: ['#2 is not on origin yet', 'builds, without a build command'],
  });
  assert.deepEqual(result.get(missing.headSha)?.unchecked, ['its latest commit is not on origin yet']);
  assert.deepEqual(result.get(release.headSha)?.unchecked, ['this request targets release']);
});
