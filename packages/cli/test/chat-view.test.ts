import assert from 'node:assert/strict';
import test from 'node:test';
import { type ChatMessage, type ChatState, defaultChatSettings } from '@clqn/shared';
import {
  chatFrame,
  hostAgentField,
  messageLines,
  orchestratorModelField,
  painter,
  picksClaudeAlias,
  plannerLimitField,
  settingsFields,
  settingsGroups,
  settingsLines,
  threaded,
  workerModelsField,
  wrap,
} from '../src/chat-view.js';
import { cells, clip, pad, take, width } from '../src/text.js';

test('supplementary CJK ideographs occupy two terminal columns', () => {
  // CJK extensions in planes 2 and 3, including compatibility ideographs.
  for (const point of [0x20000, 0x20bb7, 0x2a700, 0x2f800, 0x2fffd, 0x30000, 0x31350, 0x3fffd]) {
    const char = String.fromCodePoint(point);
    assert.equal(cells(char), 2, `U+${point.toString(16)}`);
    assert.equal(width(char), 2);
  }
  for (const point of [0x1ffff, 0x2fffe, 0x2ffff, 0x3fffe, 0x3ffff]) {
    assert.equal(cells(String.fromCodePoint(point)), 1, `U+${point.toString(16)}`);
  }
  assert.equal(width('A中😀e\u0301'), 6);
  assert.equal(cells('\u0301'), 0);
});

test('supplementary CJK text is clipped, padded, and wrapped by terminal columns', () => {
  assert.equal(width('A𠮷B'), 4);
  assert.equal(take('𠮷𠮷', 3), '𠮷');
  assert.equal(take('𠮷', 1), '');
  assert.equal(clip('𠮷𠮷', 2), '…');
  assert.equal(clip('𠮷𠮷', 3), '𠮷…');
  assert.equal(pad('𠮷', 2), '𠮷');
  assert.equal(pad('𠮷', 3), '𠮷 ');
  assert.deepEqual(wrap('𠮷𠮷𠮷', 4), ['𠮷𠮷', '𠮷']);
});

const message: ChatMessage = {
  id: '00000000-0000-4000-8000-000000000001',
  sequence: 1,
  authorId: '00000000-0000-4000-8000-000000000002',
  author: 'ana@example.com',
  role: 'member',
  createdAt: new Date().toISOString(),
  text: 'Fix the links',
  status: 'queued',
  replyTo: null,
};

test('queued and processing messages shimmer until the orchestrator answers', () => {
  const paint = painter(true);
  const queued = messageLines(message, 60, 'me', paint, 3)[0]!;
  assert.match(queued.replace(/\x1b\[\d+m/g, ''), /Pending$/);
  assert.match(queued, /\x1b\[97mP/);
  const processing = { ...message, processing: true };
  assert.match(messageLines(processing, 60, 'me', paint)[0]!.replace(/\x1b\[\d+m/g, ''), /Processing$/);
  const bright = (frame: number) =>
    [...messageLines(processing, 60, 'me', paint, frame)[0]!.matchAll(/\x1b\[97m(.)/g)].map((match) => match[1]);
  assert.deepEqual(bright(3), ['P']);
  assert.deepEqual(bright(5), ['o']);
  assert.notDeepEqual(bright(5), bright(6));
  // Handled messages never shimmer or show Processing.
  assert.doesNotMatch(messageLines({ ...processing, status: 'handled' }, 60, 'me', paint, 3)[0]!, /\x1b\[97m/);
});

test('parallel planning is editable above Save settings and displays the default 5 for a blank value', () => {
  const settings = {
    value: defaultChatSettings,
    tokenText: '',
    agentText: '',
    modelText: '',
    inviteText: '',
    deleteText: '',
    field: plannerLimitField,
    action: 'Save settings',
  };
  assert.deepEqual(settingsFields(true, false, true, true).slice(-5), [plannerLimitField, 7, 6, 10, 8]);
  assert.doesNotMatch(settingsLines(settings, 60, painter(false), 12, '').join('\n'), /Planner limit/);
  for (const [input, label] of [
    ['', '5'],
    ['7', '7'],
  ] as const) {
    const lines = settingsLines({ ...settings, plannerText: input }, 60, painter(false), 10, '');
    assert.ok(lines.length <= 10);
    assert.ok(lines.some((line) => line.trimEnd() === `› Planner limit    ${label}`));
  }
});

test('host settings show the orchestrator model and recommend stronger reasoning', () => {
  const settings = {
    value: defaultChatSettings,
    tokenText: '',
    agentText: '',
    modelText: '',
    field: orchestratorModelField,
    action: 'Start session',
  };
  const render = (extra: Partial<Parameters<typeof settingsLines>[0]>) =>
    settingsLines({ ...settings, ...extra }, 65, painter(false), 20, '').join('\n');
  assert.doesNotMatch(render({}), /Host model/);
  assert.match(render({ orchestratorRuntime: 'codex' }), /Host agent {7}Codex\n› Host model {7}Default/);
  assert.match(render({ orchestratorRuntime: 'claude' }), /←→ to pick, or type a\s+model ID/);
  assert.match(render({ orchestratorRuntime: 'codex' }), /blank for your Codex\s+default/);
  assert.match(
    render({ orchestratorRuntime: 'claude', field: hostAgentField }),
    /› Host agent {7}Claude Code[\s\S]*choose which agent CLI hosts/,
  );
  assert.match(render({ orchestratorRuntime: 'claude' }), /A stronger reasoning model is recommended/);
});

test('worker model settings are separate from the host model', () => {
  const settings = {
    value: defaultChatSettings,
    tokenText: '',
    agentText: '',
    modelText: '',
    field: workerModelsField,
    action: 'Save settings',
    orchestratorRuntime: 'codex' as const,
    agents: {
      installed: ['codex' as const],
      off: [],
      orchestratorModels: { codex: 'host-model', claude: '' },
      workerModels: 'openrouter:google/gemini-test, deepseek:deepseek-flash',
    },
  };
  const lines = settingsLines(settings, 90, painter(false), 24, '').join('\n');
  assert.match(lines, /› Worker models +openrouter:google\/gemini-test, deepseek:deepseek-flash/);
  assert.match(lines, /Host model +host-model/);
  assert.match(lines, /source:model/);
});

test('answers sit right below the message they answer', () => {
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const at = (n: number, changes: Partial<ChatMessage>): ChatMessage => ({
    ...message,
    id: id(n),
    sequence: n,
    ...changes,
  });
  const first = at(1, {});
  const second = at(2, {});
  const answerToSecond = at(3, { role: 'orchestrator', replyTo: id(2), status: 'handled' });
  const answerToFirst = at(4, { role: 'orchestrator', replyTo: id(1), status: 'handled' });
  const workerResult = at(5, { role: 'worker', replyTo: id(1), status: 'handled' });
  const memberReply = at(6, { replyTo: id(1) });
  const answerToOlder = at(7, { role: 'orchestrator', replyTo: id(9), status: 'handled' });
  const order = threaded([first, second, answerToSecond, answerToFirst, workerResult, memberReply, answerToOlder]);
  assert.deepEqual(
    order.map(({ sequence }) => sequence),
    [1, 4, 5, 2, 3, 6, 7],
  );
});

test('scrolling past the start keeps the oldest transcript page full', () => {
  const log = Array.from({ length: 40 }, (_, index) => `Log line ${index + 1}`);
  const view = {
    color: false,
    clan: 'Test',
    userId: 'me',
    messages: [{ ...message, text: log.join('\n') }],
    draft: '',
    caret: 0,
    hasOlder: false,
    approval: 0,
    approvalFocused: false,
  };
  for (const layout of [
    { columns: 80, rows: 24, expected: 14 },
    { columns: 60, rows: 14, expected: 3, notice: 'Chat disconnected' },
  ]) {
    const top = chatFrame({ ...view, ...layout, scroll: 100 });
    const visible = top.lines.flatMap((line) => line.match(/Log line \d+/) ?? []);
    assert.deepEqual(visible, log.slice(0, layout.expected));
    assert.deepEqual(chatFrame({ ...view, ...layout, scroll: 103 }), top);
  }
  const short = { ...view, columns: 80, rows: 24, messages: [{ ...message, text: log.slice(0, 15).join('\n') }] };
  assert.deepEqual(chatFrame({ ...short, scroll: 3 }), chatFrame({ ...short, scroll: 0 }));
});

test('peach-accented transcript lines keep the agents divider aligned', () => {
  const answer: ChatMessage = { ...message, id: '00000000-0000-4000-8000-000000000003', role: 'orchestrator' };
  const { lines } = chatFrame({
    columns: 100,
    rows: 24,
    color: true,
    clan: 'Test',
    userId: 'me',
    state: {
      session: { clan: 'Test', host: 'ana@example.com' },
      settings: { approval: 'manual', tokenLimit: null, agentLimit: null, allowedModels: null, commands: 'sandboxed' },
      messages: [message, answer],
      before: null,
      approvals: [],
      questions: [],
      runs: [],
      queued: 0,
      running: 0,
      usage: { tokens: 0, reserved: 0, agents: 0 },
    },
    messages: [message, answer],
    draft: '',
    caret: 0,
    scroll: 0,
    hasOlder: false,
    approval: 0,
    approvalFocused: false,
  });
  const columns = lines
    .map((line) => line.replace(/\x1b\[[\d;]*m/g, ''))
    .filter((line) => line.includes(' │ '))
    .map((line) => line.indexOf(' │ '));
  assert.ok(columns.length > 2);
  assert.equal(new Set(columns).size, 1);
});

test('this member’s running agents show a clickable Stop with their run time, and stopping asks first', () => {
  const run = (taskId: string, title: string) => ({
    messageId: taskId.replace(/.$/, 'f'),
    taskId,
    title,
    worker: 'Codex',
    estimatedTokens: 500,
    status: 'running' as const,
    tokens: null,
  });
  const mine = run('00000000-0000-4000-8000-0000000000a1', 'Mine');
  const theirs = run('00000000-0000-4000-8000-0000000000b1', 'Theirs');
  const state: ChatState = {
    messages: [],
    before: null,
    session: { host: 'lead@example.com', clan: 'Test' },
    settings: { approval: 'manual', tokenLimit: null, agentLimit: null, allowedModels: null, commands: 'sandboxed' },
    approvals: [],
    questions: [],
    runs: [mine, theirs],
    queued: 0,
    running: 2,
    usage: { tokens: 0, reserved: 0, agents: 1 },
  };
  const view = {
    columns: 120,
    rows: 24,
    color: false,
    clan: 'Test',
    userId: 'me',
    state,
    messages: [],
    draft: '',
    caret: 0,
    scroll: 0,
    hasOlder: false,
    approval: 0,
    approvalFocused: false,
    stoppable: new Map([[mine.taskId, 0]]),
    now: 12 * 60_000,
  };
  const frame = chatFrame(view);
  assert.equal(frame.stops?.length, 1);
  const [stop] = frame.stops!;
  assert.equal(stop?.taskId, mine.taskId);
  const line = frame.lines[stop!.row]!;
  assert.equal(line.slice(stop!.column, stop!.column + stop!.width), '■ Stop');
  assert.match(line, /Codex · Running · 12m/);
  assert.equal(frame.lines.filter((text) => text.includes('■ Stop')).length, 1, 'only this member’s agent');
  assert.match(frame.lines.at(-1)!, /Ctrl\+X Stop agent/);

  const confirm = chatFrame({ ...view, stopping: mine.taskId });
  assert.ok(
    confirm.lines.some((text) => text.includes('■ Stop Mine? Its work stays for a follow-up · Y Stop  N Keep')),
  );
  assert.match(confirm.lines.at(-1)!, /Y Stop {2}N Keep running/);
  assert.equal(confirm.cursor, undefined);
  // A task that can no longer be stopped asks nothing.
  assert.equal(
    chatFrame({ ...view, stopping: theirs.taskId })
      .lines.join('\n')
      .includes('Theirs?'),
    false,
  );
});

test('a queued assignment shows Cancel only when its owner can cancel it', () => {
  const queued = {
    messageId: 'message',
    taskId: 'task',
    title: 'Queued change',
    worker: 'DeepSeek',
    estimatedTokens: 500,
    status: 'queued' as const,
    tokens: null,
    canCancel: true,
  };
  const view = {
    columns: 120,
    rows: 24,
    color: false,
    clan: 'Test',
    userId: 'me',
    state: {
      messages: [],
      before: null,
      session: { host: 'lead@example.com', clan: 'Test' },
      settings: { approval: 'manual', tokenLimit: null, agentLimit: null, allowedModels: null, commands: 'sandboxed' },
      approvals: [],
      questions: [],
      runs: [queued, { ...queued, taskId: 'other', canCancel: false }],
      queued: 1,
      running: 0,
      usage: { tokens: 0, reserved: 500, agents: 0 },
    } satisfies ChatState,
    messages: [],
    draft: '',
    caret: 0,
    scroll: 0,
    hasOlder: false,
    approval: 0,
    approvalFocused: false,
    stoppable: new Map([
      [queued.taskId, undefined],
      ['other', undefined],
    ]),
  };
  const frame = chatFrame(view);
  assert.equal(frame.stops?.length, 1);
  const [cancel] = frame.stops!;
  assert.equal(cancel?.taskId, queued.taskId);
  assert.equal(frame.lines[cancel!.row]!.slice(cancel!.column, cancel!.column + cancel!.width), 'Cancel');
  assert.match(chatFrame({ ...view, stopping: queued.taskId }).lines.join('\n'), /Cancel Queued change\?.+Y Cancel/);
});

test('a long draft wraps in the composer and keeps the caret on screen', () => {
  const view = {
    color: false,
    clan: 'Test',
    userId: 'me',
    messages: [message],
    hasOlder: false,
    approval: 0,
    approvalFocused: false,
    columns: 40,
    rows: 24,
    scroll: 0,
  };
  const empty = chatFrame({ ...view, draft: '', caret: 0 });
  const draft = 'word '.repeat(30).trim();
  const frame = chatFrame({ ...view, draft, caret: draft.length });
  // The frame keeps its height, so the transcript gives up rows to the composer.
  assert.equal(frame.lines.length, empty.lines.length);
  assert.ok(frame.lines.filter((line) => line.includes('word')).length >= 3, frame.lines.join('\n'));
  assert.ok(frame.lines.every((line) => line.length <= 40));
  const start = chatFrame({ ...view, draft, caret: 0 });
  assert.ok(frame.cursor && start.cursor && frame.cursor.row > start.cursor.row);
  assert.equal(start.cursor.column, frame.lines[start.cursor.row]!.indexOf('word'));
});

test('the session action sits alone between the settings and the clan actions', () => {
  assert.deepEqual(settingsGroups(true, true, true, true, true, true), [
    [0, 1, 2, 3, 4, 5, workerModelsField, hostAgentField, orchestratorModelField, plannerLimitField, 9],
    [7],
    [6, 10, 8],
  ]);
  assert.deepEqual(settingsGroups(false, false), [[0, 1, 2, 3, 4, 5], [6], [7]]);
  const lines = settingsLines(
    {
      value: defaultChatSettings,
      tokenText: '',
      agentText: '',
      modelText: '',
      inviteText: '',
      deleteText: '',
      field: 7,
      action: 'Start session',
    },
    60,
    painter(false),
    30,
    '',
  );
  const at = (text: RegExp) => lines.findIndex((line) => text.test(line));
  assert.equal(lines[at(/Start session/) - 1], '');
  assert.equal(lines[at(/Start session/) + 1], '');
  assert.equal(lines[at(/Invite/) + 1], '  Delete clan      Type the clan name');
  assert.equal(lines[at(/Delete clan/) + 1], '  Sign out');
});

test('typed settings rows show an inverse caret that follows the cursor', () => {
  const paint = painter(true);
  const settings = {
    value: defaultChatSettings,
    tokenText: '',
    agentText: '',
    modelText: '',
    field: workerModelsField,
    action: 'Save settings',
    orchestratorRuntime: 'codex' as const,
    agents: {
      installed: ['codex' as const],
      off: [],
      orchestratorModels: { codex: 'gpt', claude: '' },
      workerModels: 'abc',
    },
  };
  const row = (extra: Partial<Parameters<typeof settingsLines>[0]>) =>
    settingsLines({ ...settings, ...extra }, 60, paint, 30, '').find((line) => line.includes('\x1b[7m'))!;
  assert.match(row({ caret: 1 }), /a.*\x1b\[7mb.*c/);
  assert.match(row({}), /abc.*\x1b\[7m /);
  assert.match(row({ field: orchestratorModelField, caret: 0 }), /Host model.*\x1b\[7mg.*pt/);
  // A long value scrolls so the caret stays visible.
  const long = row({ agents: { ...settings.agents, workerModels: `${'x'.repeat(200)}END` } });
  assert.match(long, /END.*\x1b\[7m /);
  assert.doesNotMatch(row({ field: 0 }) ?? '', /\x1b\[7m/);
});

test('Claude Code host models cycle short names with ←→ until a full ID is typed', () => {
  assert.ok(picksClaudeAlias(orchestratorModelField, 'claude', ''));
  assert.ok(picksClaudeAlias(orchestratorModelField, 'claude', 'sonnet'));
  assert.ok(!picksClaudeAlias(orchestratorModelField, 'claude', 'claude-opus-4-8'));
  assert.ok(!picksClaudeAlias(orchestratorModelField, 'codex', ''));
  assert.ok(!picksClaudeAlias(workerModelsField, 'claude', ''));
  const keys = (model: string, runtime: 'claude' | 'codex' = 'claude') =>
    settingsLines(
      {
        value: defaultChatSettings,
        tokenText: '',
        agentText: '',
        modelText: '',
        field: orchestratorModelField,
        action: 'Save settings',
        orchestratorRuntime: runtime,
        agents: { installed: [runtime], off: [], orchestratorModels: { codex: model, claude: model } },
      },
      90,
      painter(false),
      30,
      '',
    ).find((line) => line.startsWith('↑↓'));
  assert.match(keys('opus')!, /←→ Change/);
  assert.match(keys('claude-opus-4-8')!, /←→ Cursor/);
  assert.match(keys('', 'codex')!, /←→ Cursor/);
});

test('a wide character under the caret keeps the settings row within its width', () => {
  const row = settingsLines(
    {
      value: defaultChatSettings,
      tokenText: '',
      agentText: '',
      modelText: `${'m'.repeat(80)}界`,
      field: 3,
      caret: 80,
      action: 'Save settings',
    },
    40,
    painter(false),
    30,
    '',
  ).find((line) => line.startsWith('› Models'))!;
  assert.ok(width(row) <= 40);
  assert.match(row, /界$/);
});

test('the Claude Code Host model hint follows whether ←→ picks or moves the caret', () => {
  const hint = (model: string) =>
    settingsLines(
      {
        value: defaultChatSettings,
        tokenText: '',
        agentText: '',
        modelText: '',
        field: orchestratorModelField,
        action: 'Save settings',
        orchestratorRuntime: 'claude',
        agents: { installed: ['claude'], off: [], orchestratorModels: { codex: '', claude: model } },
      },
      120,
      painter(false),
      30,
      '',
    ).join('\n');
  assert.match(hint('opus'), /←→ to pick, or type a model ID/);
  assert.match(hint('claude-opus-4-8'), /Type a model ID, or clear it to pick with ←→/);
});
