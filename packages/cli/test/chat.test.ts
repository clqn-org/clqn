import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { type ChatState, type ClqnClient, defaultChatSettings } from '@clqn/shared';
import { runChat } from '../src/chat.js';
import type { Offer } from '../src/sharing.js';

type Options = NonNullable<Parameters<typeof runChat>[3]>;

// Runs the real chat screen against a scripted keyboard and a recorded terminal.
async function openChat(t: TestContext, collisions: NonNullable<Options['collisions']>) {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: () => stdin });
  let screen: string[] = [];
  const stdout = Object.assign(new PassThrough(), {
    isTTY: true,
    columns: 110,
    rows: 30,
    write(text: string) {
      for (const [, row, line] of text.matchAll(/\x1b\[(\d+);1H\x1b\[2K((?:(?!\x1b\[\d+;1H)[\s\S])*)/g))
        screen[Number(row) - 1] = line!.replace(/\x1b\[[?\d;]*[A-Za-z]|\x1b\]8;;[^\x1b]*\x1b\\/g, '');
      if (text.includes('\x1b[J')) screen = screen.slice(0, 30);
      return true;
    },
  });
  const repository = {
    slug: 'owner/project',
    baseBranch: 'main',
    baseSha: 'a'.repeat(40),
    branch: 'clqn/task-1',
    headSha: 'b'.repeat(40),
    prNumber: 12,
    prUrl: 'https://github.com/owner/project/pull/12',
    mergeCommitSha: null,
    state: 'open' as const,
  };
  const session = { clan: 'Docs', host: 'lead@example.com' };
  const state: ChatState = {
    session,
    settings: defaultChatSettings,
    messages: [],
    before: null,
    approvals: [],
    questions: [],
    queued: 0,
    running: 0,
    runs: [],
    mergeQueue: [{ taskId: 'task', title: 'Add rate limits', repository }],
    usage: { tokens: 0, reserved: 0, agents: 0 },
  };
  const api = {
    whoami: async () => ({ id: 'user', email: 'lead@example.com' }),
    chatInfo: async () => ({ session, clan: 'Docs', canStart: true, settings: defaultChatSettings }),
    joinChat: async () => session,
    chatState: async () => state,
  } as unknown as ClqnClient;
  const saved = { stdin: process.stdin, stdout: process.stdout };
  const use = (streams: object) => {
    for (const [name, value] of Object.entries(streams))
      Object.defineProperty(process, name, { value, configurable: true });
  };
  use({ stdin, stdout });
  // The chat reads both streams as it starts, before its first request.
  const closed = runChat(api, 'clan', undefined, { collisions });
  use(saved);
  t.after(async () => {
    stdin.write('\x03');
    await closed;
  });
  const shows = async (pattern: RegExp) => {
    for (let i = 0; i < 400 && !pattern.test(screen.join('\n')); i++) await delay(5);
    assert.match(screen.join('\n'), pattern);
  };
  const press = async (key: string) => {
    stdin.write(key);
    await delay(20);
  };
  await shows(/Join session/);
  await press('\r');
  await shows(/Message Orchestrator/);
  return {
    press,
    shows,
    resize(columns: number, rows: number) {
      Object.assign(stdout, { columns, rows });
      screen = [];
      stdout.emit('resize');
    },
  };
}

const shown = { terms: `Everything that is shared.\n${'A long term that wraps. '.repeat(20)}` } as Offer;
const collisions = (changes: Partial<NonNullable<Options['collisions']>> = {}) => ({
  enabled: () => true,
  offer: async () => shown,
  turnOn: async () => '',
  turnOff: async () => '',
  status: () => undefined,
  unfinished: () => [],
  compare: () => undefined,
  comparing: () => false,
  requestCollisions: () => undefined,
  ...changes,
});

test('the chat shows who is changing what and which work collides', async (t) => {
  const chat = await openChat(
    t,
    collisions({
      status: () => 'Collides with ben (login-fix) in api.ts',
      unfinished: () => [
        { name: 'ben', label: 'login-fix', branch: 'login-fix', files: ['api.ts', 'app.ts'], collides: true },
        { name: 'cam', label: 'docs', branch: 'docs', files: ['a.md'], collides: false },
      ],
    }),
  );
  await chat.shows(/Unfinished work · 2/);
  await chat.shows(/! ben · login-fix\s+2 files/);
  await chat.shows(/· cam · docs\s+1 file/);
  await chat.shows(/Collides with ben \(login-fix\) in api\.ts/);
});

test('collisions are turned on only after everything they share has been on screen', async (t) => {
  let on = false;
  const agreed: Offer[] = [];
  const chat = await openChat(
    t,
    collisions({
      enabled: () => on,
      turnOn: async (offer) => {
        agreed.push(offer);
        on = true;
        return 'Collisions on · sharing as ann';
      },
      turnOff: async () => {
        on = false;
        return 'Collisions off';
      },
    }),
  );
  await chat.press('\x13');
  await chat.shows(/Collisions\s+Off/);
  // The session action is selected first; the row above it is Collisions.
  await chat.press('\x1b[A');
  await chat.shows(/› Collisions\s+Off/);
  await chat.press('\r');
  await chat.shows(/Turn on collision warnings\?[\s\S]*Everything that is shared\.[\s\S]*Y Turn on/);
  await chat.press('\r');
  await chat.press('n');
  await chat.shows(/› Collisions\s+Off/);
  assert.deepEqual(agreed, [], 'Enter and N agree to nothing');
  await chat.press('\r');
  await chat.shows(/Y Turn on/);
  chat.resize(28, 12);
  await chat.press('\x1b[B');
  await chat.shows(/Enlarge the terminal to\s+read what this shares/);
  await chat.press('y');
  assert.deepEqual(agreed, [], 'a yes needs the terms on screen');
  chat.resize(110, 30);
  await chat.press('\x1b[B');
  await chat.shows(/Y Turn on/);
  await chat.press('y');
  await chat.shows(/› Collisions\s+On/);
  await chat.shows(/sharing as ann/);
  await chat.press('\r');
  await chat.shows(/› Collisions\s+Off/);
  assert.equal(agreed.length, 1);
  assert.equal(agreed[0], shown, 'a yes is to what was on screen, not to newer settings');
});

test('the leader sees what a pull request collides with while deciding on it', async (t) => {
  const compared = new Set<number>();
  let answer: { collisions: string[]; unchecked: string[] } | undefined;
  const chat = await openChat(
    t,
    collisions({
      compare(requests) {
        for (const { number } of requests) compared.add(number);
      },
      comparing: () => answer === undefined,
      requestCollisions: (headSha) => (headSha === 'b'.repeat(40) ? answer : undefined),
    }),
  );
  assert.equal(compared.size, 0, 'nothing is fetched until the screen is open');
  await chat.press('\x0c');
  await chat.shows(/#12 · 1 of 1/);
  await chat.shows(/Comparing with other open work/);
  assert.ok(compared.has(12));
  answer = { collisions: ['Conflicts with #13 Split the routes in api.ts'], unchecked: [] };
  await chat.press('\x1b[A');
  await chat.shows(/! Conflicts with #13 Split the routes in api\.ts/);
  await chat.shows(/Y Approve merge/);
  answer = { collisions: [], unchecked: [] };
  await chat.press('\x1b[A');
  await chat.shows(/Fits with all other open work/);
});
