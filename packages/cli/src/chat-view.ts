import { type ChatMessage, type ChatSettings, type ChatState, defaultPlannerLimit } from '@clqn/shared';

import type { AgentChoices } from './agent-runner.js';
import { type Runtime, runtimeNames } from './agent-session.js';
import type { Unfinished } from './collisions.js';
import { markdownLines } from './markdown.js';
import { terminalSizeNotice } from './terminal.js';
import { cells, characters, clip, type Paint, pad, painter, plain, take, width } from './text.js';

export { characters, clip, type Paint, pad, painter, plain, width };

export function wrap(text: string, limit: number) {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const chars = characters(plain(paragraph));
    let start = 0;
    let used = 0;
    let space = -1;
    for (let i = 0; i < chars.length; i++) {
      const char = chars[i]!;
      if (used + cells(char) > limit) {
        const end = space > start ? space : i;
        lines.push(chars.slice(start, end).join(''));
        start = end;
        while (chars[start] === ' ') start++;
        i = start - 1;
        used = 0;
        space = -1;
      } else {
        used += cells(char);
        if (char === ' ') space = i;
      }
    }
    lines.push(chars.slice(start).join(''));
  }
  return lines;
}

export const marginFor = (columns: number) => (columns >= 60 ? 2 : 0);
const sidebarFor = (content: number) => (content >= 72 ? Math.min(34, Math.floor(content * 0.29)) : 0);
export function transcriptColumns(columns: number) {
  const content = columns - 2 * marginFor(columns);
  const sidebar = sidebarFor(content);
  return sidebar ? content - sidebar - 3 : content;
}

export const name = (value: string) => plain(value.includes('@') ? value.split('@')[0]! : value);
export const number = (value: number) =>
  value < 1000
    ? String(value)
    : Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(value).toLowerCase();
export const limit = (value: number | null) => (value === null ? '∞' : number(value));
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const statuses = {
  queued: ['◌', 'Pending', 'muted'],
  handled: ['✓', 'Handled', 'active'],
  clarification: ['?', 'Needs clarification', 'warning'],
  approval: ['◆', 'Awaiting approval', 'warning'],
  declined: ['×', 'Declined', 'muted'],
} as const;
export const runStatuses = {
  queued: ['◌', 'Queued', 'muted'],
  running: ['◉', 'Running', 'accent'],
  done: ['✓', 'Done', 'active'],
  released: ['×', 'Released', 'muted'],
} as const;

export interface Frame {
  lines: string[];
  cursor?: { row: number; column: number };
}
// A clickable Stop label in the agents sidebar, by 0-based frame row and column.
export interface StopTarget {
  row: number;
  column: number;
  width: number;
  taskId: string;
}
interface ChatFrame extends Frame {
  history?: { offset: number; max: number };
  stops?: StopTarget[];
}
interface SettingsView {
  value: ChatSettings;
  tokenText: string;
  agentText: string;
  modelText: string;
  // The leader's draft for the clan's parallel planning limit; undefined hides the row.
  plannerText?: string | undefined;
  // Agent CLIs on this machine; undefined until they are found.
  agents?: AgentChoices | undefined;
  orchestratorRuntime?: Runtime | undefined;
  // The email being typed in the leader-only Invite row; undefined hides the row.
  inviteText?: string | undefined;
  // The clan name being typed in the leader-only Delete clan row; undefined hides the row.
  deleteText?: string | undefined;
  backupHosting?: boolean | undefined;
  // Whether this clone shares unfinished work; undefined hides the row.
  collisions?: boolean | undefined;
  field: number;
  // Caret position, in characters, within the selected text row; undefined means the end.
  caret?: number | undefined;
  action: string;
}
interface View {
  columns: number;
  rows: number;
  color: boolean;
  clan: string;
  host?: string | undefined;
  userId: string;
  state?: ChatState | undefined;
  // Animation frame for the message the orchestrator is processing.
  frame?: number | undefined;
  messages: ChatMessage[];
  settings?: SettingsView | undefined;
  draft: string;
  caret: number;
  scroll: number;
  hasOlder: boolean;
  approval: number;
  approvalFocused: boolean;
  hasPullRequests?: boolean;
  // Work that is not merged yet, in clones that share it.
  unfinished?: Unfinished[] | undefined;
  reply?: ChatMessage | undefined;
  notice?: string | undefined;
  // Running tasks this member can stop, with when this machine started each.
  stoppable?: Map<string, number | undefined> | undefined;
  // The task whose stop waits for y/n.
  stopping?: string | undefined;
  now?: number | undefined;
}

export const elapsed = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};
const stopLabel = '■ Stop';

// A bright band sweeps across muted text, like Claude Code's working status.
export function shimmer(text: string, frame: number, paint: Paint) {
  const chars = characters(text);
  const at = (frame % (chars.length + 6)) - 3;
  return chars
    .map((char, i) => {
      const distance = Math.abs(i - at);
      return paint(char, distance === 0 ? [97] : distance === 1 ? [37] : 'muted');
    })
    .join('');
}

// Puts each orchestrator or worker answer right below the message it answers, after earlier answers to it.
// Answers to messages outside the loaded history stay where they were sent.
export function threaded(messages: ChatMessage[]) {
  const ids = new Set(messages.map(({ id }) => id));
  const answers = new Map<string, ChatMessage[]>();
  const top: ChatMessage[] = [];
  for (const message of messages) {
    const parent = message.role !== 'member' && message.replyTo && ids.has(message.replyTo) ? message.replyTo : '';
    if (parent) answers.set(parent, [...(answers.get(parent) ?? []), message]);
    else top.push(message);
  }
  const ordered: ChatMessage[] = [];
  const add = (message: ChatMessage) => {
    ordered.push(message);
    for (const answer of answers.get(message.id) ?? []) add(answer);
  };
  for (const message of top) add(message);
  return ordered;
}

export function messageLines(
  message: ChatMessage,
  columns: number,
  userId: string,
  paint: Paint = (text) => text,
  frame = 0,
) {
  const isMember = message.role === 'member';
  // Messages waiting for the orchestrator shimmer, whether queued or being processed.
  const active = isMember && message.status === 'queued';
  const [icon, status, tone] = message.processing
    ? (['◌', 'Processing', 'muted'] as const)
    : isMember
      ? statuses[message.status]
      : (['›', '', 'accent'] as const);
  const author = isMember && message.authorId === userId ? 'You' : name(message.author);
  const stamp = time.format(new Date(message.createdAt));
  const label = clip(author, Math.max(1, columns - status.length - 13));
  const header =
    `${paint(icon, tone)} ${paint(label, isMember ? 'bold' : 'accent')}  ${paint(stamp, 'muted')}` +
    (status && width(label) + status.length + 11 <= columns
      ? `  ${active ? shimmer(status, frame, paint) : paint(status, tone)}`
      : '');
  const body = isMember
    ? wrap(message.text, Math.max(2, columns - 2))
    : markdownLines(message.text, Math.max(2, columns - 2), paint);
  return [header, ...body.map((line) => `  ${line}`)];
}

// The draft wraps at the terminal width. Long drafts show the rows around the caret.
function compose(view: View, columns: number, paint: Paint, maxRows: number) {
  if (!view.draft)
    return { lines: [`${paint('›', 'accent')} ${paint('Message Orchestrator', 'muted')}`], row: 0, column: 2 };
  const limit = Math.max(1, columns - 2);
  const caret = characters(view.draft.slice(0, view.caret)).length;
  const rows: string[] = [''];
  let used = 0;
  let at = { row: 0, column: 0 };
  characters(view.draft).forEach((char, index) => {
    if (used + cells(char) > limit) {
      rows.push('');
      used = 0;
    }
    if (index === caret) at = { row: rows.length - 1, column: used };
    rows[rows.length - 1] += char;
    used += cells(char);
  });
  if (caret >= characters(view.draft).length) {
    if (used >= limit) {
      rows.push('');
      used = 0;
    }
    at = { row: rows.length - 1, column: used };
  }
  const first = Math.max(0, Math.min(at.row - maxRows + 1, rows.length - maxRows));
  const shown = rows.slice(first, first + maxRows);
  return {
    lines: shown.map((row, index) => `${first + index ? ' ' : paint('›', 'accent')} ${row}`),
    row: at.row - first,
    column: 2 + at.column,
  };
}

function agentsText(agents: SettingsView['agents']) {
  if (!agents) return 'Checking…';
  if (!agents.installed.length) return 'No Codex or Claude Code installed';
  return agents.installed
    .map((runtime) => `${runtimeNames[runtime]} ${agents.off.includes(runtime) ? 'off' : 'on'}`)
    .join(' · ');
}

// The backup row can appear while settings are open. Give it a stable ID outside the other rows.
export const backupHostingField = 9;
export const deleteClanField = 10;
export const plannerLimitField = 11;
export const orchestratorModelField = 12;
export const workerModelsField = 13;
export const hostAgentField = 14;
export const collisionsField = 15;
// Claude Code's short names follow the newest model in each family, so this list does not go stale.
// Blank keeps the CLI's default.
export const claudeModelAliases = ['', 'opus', 'sonnet', 'haiku', 'fable'];
// ←→ picks a short name when the Host model row for Claude Code is blank or holds one; otherwise it moves the caret.
export const picksClaudeAlias = (field: number, runtime: Runtime | undefined, value: string | undefined) =>
  field === orchestratorModelField && runtime === 'claude' && claudeModelAliases.includes((value ?? '').trim());
// Settings, then the session action on its own, then clan and account actions.
export const settingsGroups = (
  hasInvite: boolean,
  hasBackup: boolean,
  hasDelete = false,
  hasPlanner = false,
  hasOrchestratorModel = false,
  hasWorkerModels = false,
  hasCollisions = false,
) => [
  [
    0,
    1,
    2,
    3,
    4,
    5,
    ...(hasWorkerModels ? [workerModelsField] : []),
    ...(hasOrchestratorModel ? [hostAgentField, orchestratorModelField] : []),
    ...(hasPlanner ? [plannerLimitField] : []),
    ...(hasBackup ? [backupHostingField] : []),
    ...(hasCollisions ? [collisionsField] : []),
  ],
  [hasInvite ? 7 : 6],
  [...(hasInvite ? [6] : []), ...(hasDelete ? [deleteClanField] : []), hasInvite ? 8 : 7],
];
export const settingsFields = (...args: Parameters<typeof settingsGroups>) => settingsGroups(...args).flat();

// The raw text of an editable row, or undefined for rows that are not typed into.
export function settingText(settings: Omit<SettingsView, 'action'>, field: number, runtime?: Runtime) {
  if (field === 1) return settings.tokenText;
  if (field === 2) return settings.agentText;
  if (field === 3) return settings.modelText;
  if (field === 6) return settings.inviteText;
  if (field === deleteClanField) return settings.deleteText;
  if (field === plannerLimitField) return settings.plannerText;
  if (field === orchestratorModelField) return runtime && settings.agents?.orchestratorModels[runtime];
  if (field === workerModelsField) return settings.agents?.workerModels;
}

// Shows the text around the caret as an inverse cell; an empty row puts the caret on its muted placeholder.
function editing(value: string, caret: number, room: number, placeholder: string, paint: Paint) {
  const chars = characters(plain(value));
  if (!chars.length) {
    const [first = ' ', ...rest] = characters(placeholder);
    return paint(first, [7]) + paint(take(rest.join(''), room - cells(first)), 'muted');
  }
  const at = Math.max(0, Math.min(caret, chars.length));
  let start = at;
  let used = 0;
  const under = chars[at] ?? ' ';
  while (start > 0 && used + cells(chars[start - 1]!) + cells(under) <= room) used += cells(chars[--start]!);
  return (
    paint(chars.slice(start, at).join(''), 'accent') +
    paint(under, [7]) +
    paint(take(chars.slice(at + 1).join(''), room - used - cells(under)), 'accent')
  );
}

// The selected setting row and the notice always fit; the hint, title, key help, and blank lines fill what room is left.
export function settingsLines(settings: SettingsView, columns: number, paint: Paint, room: number, notice: string) {
  const hasInvite = settings.inviteText !== undefined;
  const runtime = settings.orchestratorRuntime;
  const groups = settingsGroups(
    hasInvite,
    settings.backupHosting !== undefined,
    settings.deleteText !== undefined,
    settings.plannerText !== undefined,
    runtime !== undefined,
    settings.agents?.workerModels !== undefined,
    settings.collisions !== undefined,
  );
  const fields = groups.flat();
  const rows: Record<number, [label: string, value: string, placeholder?: string, suffix?: string]> = {
    0: ['Spawn approval', settings.value.approval === 'manual' ? 'Manual' : 'Automatic'],
    1: ['Token limit', settings.tokenText, '∞'],
    2: ['Agent limit', settings.agentText, '∞'],
    3: ['Models', settings.modelText, 'Any'],
    4: [
      'Worker commands',
      { off: 'Off', sandboxed: 'Sandboxed', unrestricted: 'Unrestricted' }[settings.value.commands],
    ],
    5: ['Agents', agentsText(settings.agents)],
    [workerModelsField]: ['Worker models', settings.agents?.workerModels ?? '', 'Off'],
    ...(runtime ? { [hostAgentField]: ['Host agent', runtimeNames[runtime]] } : {}),
    [orchestratorModelField]: [
      'Host model',
      (runtime && settings.agents?.orchestratorModels[runtime]) ?? '',
      'Default',
    ],
    [plannerLimitField]: ['Planner limit', settings.plannerText ?? '', String(defaultPlannerLimit)],
    [backupHostingField]: ['Backup hosting', settings.backupHosting ? 'On' : 'Off'],
    [collisionsField]: ['Collisions', settings.collisions ? 'On' : 'Off'],
    ...(hasInvite ? { 6: ['Invite', settings.inviteText ?? '', 'Type an email'] } : {}),
    [deleteClanField]: ['Delete clan', settings.deleteText ?? '', 'Type the clan name'],
    [hasInvite ? 7 : 6]: [settings.action, ''],
    [hasInvite ? 8 : 7]: ['Sign out', ''],
  };
  const text = settingText(settings, settings.field, runtime);
  const typing = text !== undefined && !picksClaudeAlias(settings.field, runtime, text);
  const hint =
    hasInvite && settings.field === 6
      ? 'Type a teammate’s email and press Enter to invite them to this clan.'
      : settings.field === deleteClanField
        ? 'Type this clan’s name and press Enter to delete it for every member. This cannot be undone.'
        : settings.field === backupHostingField
          ? 'Press Enter to allow or stop backup hosting on this device.'
          : settings.field === collisionsField
            ? settings.collisions
              ? 'Press Enter to stop sharing and remove your unfinished work from origin.'
              : 'Press Enter to see what finding conflicting work early would share, before you decide.'
            : settings.field === plannerLimitField
              ? `Enter a maximum for the clan. Blank uses ${defaultPlannerLimit}, fewer on low memory.`
              : settings.field === hostAgentField
                ? 'Press ←→ to choose which agent CLI hosts the orchestrator. Saving applies to new turns.'
                : settings.field === orchestratorModelField
                  ? runtime === 'claude'
                    ? `A stronger reasoning model is recommended. ${typing ? 'Type a model ID, or clear it to pick with ←→.' : '←→ to pick, or type a model ID.'}`
                    : 'A stronger reasoning model is recommended. Type a model ID, or leave it blank for your Codex default.'
                  : settings.field === workerModelsField
                    ? 'Enter comma-separated source:model IDs, such as deepseek:deepseek-flash. Blank turns configured workers off.'
                    : 'Enter a whole number or none for unlimited; models comma-separated, blank for any.';
  const hintLines = wrap(hint, columns).map((line) => paint(line, 'muted'));
  // In the smallest terminals, show the rows around the selected one when they do not all fit.
  const shownRows = Math.max(1, Math.min(fields.length, room - (notice ? 1 : 0)));
  const selected = Math.max(0, fields.indexOf(settings.field));
  const first = Math.max(0, Math.min(selected - Math.floor(shownRows / 2), fields.length - shownRows));
  const visible = new Set(fields.slice(first, first + shownRows));
  let spare = room - visible.size - (notice ? 1 : 0);
  const fits = (lines: number) => {
    if (spare < lines) return false;
    spare -= lines;
    return true;
  };
  const shownGroups = groups
    .map((group) => group.filter((field) => visible.has(field)))
    .filter((group) => group.length);
  const [showHint, showTitle, showGroups, showKeys, showGap, showTop] = [
    fits(hintLines.length),
    fits(1),
    fits(shownGroups.length - 1),
    fits(2),
    fits(1),
    fits(1),
  ];
  const line = (field: number) => {
    const [label, value, placeholder = '', suffix = ''] = rows[field]!;
    const name = value || placeholder ? pad(label, 17) : label;
    if (field !== settings.field) return clip(`  ${name}${plain(value) || placeholder}${suffix}`, columns);
    const room = columns - 2 - width(name) - width(suffix);
    if (!typing || room < 2) return paint(clip(`› ${name}${plain(value) || placeholder}${suffix}`, columns), 'accent');
    return (
      paint(`› ${name}`, 'accent') +
      editing(value, settings.caret ?? value.length, room, placeholder, paint) +
      paint(suffix, 'accent')
    );
  };
  return [
    ...(showTop ? [''] : []),
    ...(showTitle ? [paint('Session settings', 'bold')] : []),
    ...(showGap ? [''] : []),
    ...shownGroups.flatMap((group, index) => [...(index && showGroups ? [''] : []), ...group.map(line)]),
    ...(showKeys
      ? ['', paint(clip(`↑↓ Move  ←→ ${typing ? 'Cursor' : 'Change'}  Enter Select  Esc Back`, columns), 'muted')]
      : []),
    ...(showHint ? hintLines : []),
    ...(notice ? [notice] : []),
  ];
}

// What turning on collision warnings means. A yes counts only while all of it is on screen.
export function sharingFrame(view: { columns: number; rows: number; color: boolean; terms: string }) {
  const { columns, rows } = view;
  const paint = painter(view.color);
  const lines = [
    paint(clip('Turn on collision warnings?', columns), 'bold'),
    '',
    ...view.terms.split('\n').flatMap((paragraph) => [...wrap(paragraph, Math.max(1, columns)), '']),
    paint('Y Turn on · N Back', 'warning'),
  ];
  const readable = columns >= 28 && lines.length <= rows;
  return {
    readable,
    lines: readable
      ? lines
      : wrap('Enlarge the terminal to read what this shares. N goes back.', Math.max(1, columns)).slice(0, rows),
  };
}

export function chatFrame(view: View): ChatFrame {
  const columns = Math.max(1, view.columns);
  const rows = Math.max(1, view.rows);
  const paint = painter(view.color);
  const sizeNotice = terminalSizeNotice(columns, rows);
  if (sizeNotice) return { lines: [sizeNotice] };
  const margin = marginFor(columns);
  const content = columns - 2 * margin;
  const rule = paint('─'.repeat(content), 'muted');
  const header = clip(`◆ clqn / ${plain(view.clan)}`, content);
  const host = view.host ? `  ·  hosted by ${name(view.host)}` : '';
  const lines = [
    paint(header.slice(0, 6), 'accent') +
      paint(header.slice(6), 'bold') +
      paint(take(host, content - width(header)), 'muted'),
    rule,
  ];
  const finish = (cursor?: Frame['cursor']) => ({
    lines: lines.slice(0, rows).map((line) => ' '.repeat(margin) + line),
    ...(cursor && cursor.row < rows ? { cursor: { row: cursor.row, column: cursor.column + margin } } : {}),
  });
  const notice = view.notice ? paint(clip(plain(view.notice), content), 'warning') : '';
  if (view.settings) {
    lines.push(...settingsLines(view.settings, content, paint, rows - lines.length, notice));
    return finish();
  }

  const state = view.state;
  const right = sidebarFor(content);
  const left = transcriptColumns(columns);
  const heading = (label: string, span: number) =>
    paint(
      `${clip(label, span)}${'─'.repeat(Math.max(0, span - width(label) - 1)).padStart(Math.max(0, span - width(label)), ' ')}`,
      'muted',
    );
  const runLabel = `Agents · ${state?.running ?? 0} running`;
  const orchestrator = state?.work ? 'Orchestrator' : `Orchestrator · ${state?.queued ?? 0} queued`;
  const sep = paint(' │ ', 'muted');
  lines.push(heading(orchestrator, left) + (right ? sep + heading(runLabel, right) : ''));

  const transcript = view.messages.length
    ? view.messages.flatMap((message) => messageLines(message, left, view.userId, paint, view.frame))
    : wrap('Send a task, question, or context to the orchestrator.', left).map((line) => paint(line, 'muted'));
  const runs = state?.runs ?? [];
  // The queued or running task this sidebar row can act on.
  const activityStops: (string | undefined)[] = [];
  const canStop = (run: (typeof runs)[number]) =>
    (run.status === 'running' || (run.status === 'queued' && run.canCancel)) &&
    view.stoppable?.has(run.taskId) === true;
  const activity = right
    ? runs.flatMap((run) => {
        const [glyph, label, tone] = runStatuses[run.status];
        const repository = run.repository;
        const stop = canStop(run);
        const since = stop ? view.stoppable?.get(run.taskId) : undefined;
        const time = since === undefined ? '' : ` · ${elapsed((view.now ?? Date.now()) - since)}`;
        const detail = repository?.prNumber
          ? `PR #${repository.prNumber} · ${repository.state === 'merged' ? 'Merged' : name(run.worker)}`
          : `${name(run.worker)} · ${repository ? 'Publishing' : label}${time}`;
        const amount = run.tokens === null ? `~${number(run.estimatedTokens)}` : number(run.tokens);
        const labelWidth = Math.max(1, right - width(amount) - 1);
        activityStops.push(undefined, stop ? run.taskId : undefined);
        const info = stop
          ? `${paint(pad(clip(`  ${detail}`, right - stopLabel.length - 1), right - stopLabel.length - 1), 'muted')} ${paint(run.status === 'queued' ? 'Cancel' : stopLabel, view.stopping === run.taskId ? 'warning' : 'accent')}`
          : paint(clip(`  ${detail}`, right), 'muted');
        return [
          `${paint(glyph, tone)}${pad(clip(` ${plain(run.title)}`, Math.max(1, labelWidth - 1)), labelWidth - 1)} ${paint(amount, 'muted')}`,
          info,
        ];
      })
    : [];
  if (right && view.unfinished?.length) {
    const share = view.unfinished;
    activity.push(...(activity.length ? [''] : []), heading(`Unfinished work · ${share.length}`, right));
    for (const { name: who, label, files, collides } of share) {
      const amount = `${files.length} file${files.length === 1 ? '' : 's'}`;
      const room = Math.max(1, right - width(amount) - 2);
      activity.push(
        `${paint(collides ? '!' : '·', collides ? 'warning' : 'muted')}${pad(clip(` ${plain(who)} · ${plain(label)}`, room), room)} ${paint(amount, collides ? 'warning' : 'muted')}`,
      );
    }
  }
  const stops: StopTarget[] = [];
  const stopping = runs.find((run) => run.taskId === view.stopping && canStop(run));
  const pending = state?.approvals[view.approval];
  const question = view.reply ?? state?.questions[0];
  const count = state?.approvals.length ?? 0;
  const approvalKey = view.approvalFocused ? '› y/n' : '◆ Ctrl+P';
  const approvalPrefix = `${approvalKey}  Spawn · `;
  const approvalSuffix = pending
    ? `${pending.model ? ` · ${plain(pending.model)}` : ''} · ${number(pending.estimatedTokens)} est.${count > 1 ? `  (${view.approval + 1}/${count})` : ''}`
    : '';
  const attention = [
    stopping
      ? paint(
          clip(
            stopping.status === 'queued'
              ? `Cancel ${plain(stopping.title)}? You can ask to continue it later · Y Cancel  N Keep`
              : `■ Stop ${plain(stopping.title)}? Its work stays for a follow-up · Y Stop  N Keep`,
            content,
          ),
          'warning',
        )
      : '',
    pending
      ? paint(
          clip(
            `${approvalPrefix}${clip(plain(pending.title), Math.max(1, content - width(approvalPrefix + approvalSuffix)))}${approvalSuffix}`,
            content,
          ),
          'warning',
        )
      : '',
    question
      ? paint(clip(`${view.reply ? '› Replying' : '? Ctrl+Q Reply'}  ${plain(question.text)}`, content), 'warning')
      : '',
    notice,
  ].filter(Boolean);
  const composer = compose(view, content, paint, Math.max(1, Math.min(5, rows - 16)));
  const transcriptRows = rows - 7 - composer.lines.length - attention.length - Number(!right);
  const liveHeight = Math.max(1, transcriptRows);
  const historyHeight = Math.max(1, transcriptRows - Number(rows >= 15));
  // Leave a full page at the top, accounting for the history hint shown while scrolled back.
  const max = view.messages.length && transcript.length > liveHeight ? transcript.length - historyHeight : 0;
  const offset = Math.max(0, Math.min(view.scroll, max));
  const older = offset > 0 && rows >= 15;
  const height = offset > 0 ? historyHeight : liveHeight;
  const end = transcript.length - offset;
  const visible = transcript.slice(Math.max(0, end - height), end);
  for (let i = 0; i < height; i++) {
    const line = visible[i] ?? '';
    if (!right) {
      lines.push(line);
    } else {
      // Only the trusted styles generated here have ANSI sequences.
      const visibleWidth = width(line.replace(/\x1b\[[\d;]*m/g, ''));
      const taskId = activityStops[i];
      if (taskId)
        stops.push({
          row: lines.length,
          column: margin + left + 3 + right - stopLabel.length,
          width: stopLabel.length,
          taskId,
        });
      lines.push(line + ' '.repeat(Math.max(0, left - visibleWidth)) + sep + (activity[i] ?? ''));
    }
  }
  if (older) lines.push(paint(clip('↑ Chat history · End returns to latest', content), 'muted'));
  if (!right) {
    const active = runs.find((run) => run.status === 'running') ?? runs[0];
    lines.push(
      paint(
        clip(
          `${runLabel}${active ? `  ·  ${plain(active.title)} ${active.tokens === null ? `~${number(active.estimatedTokens)}` : number(active.tokens)}` : ''}`,
          content,
        ),
        'muted',
      ),
    );
  }
  lines.push(...attention, rule);
  const composerRow = lines.length + composer.row;
  lines.push(...composer.lines, rule);

  if (state) {
    const { settings, usage } = state;
    const filled = settings.tokenLimit
      ? Math.min(7, Math.ceil((7 * (usage.tokens + usage.reserved)) / settings.tokenLimit))
      : 0;
    const bar = paint('━'.repeat(filled) + '┄'.repeat(7 - filled), 'accent');
    const reserved = usage.reserved ? ` + ${number(usage.reserved)} est.` : '';
    const summary = `${number(usage.tokens)}/${limit(settings.tokenLimit)} tokens${reserved}  ·  ${usage.agents}/${limit(settings.agentLimit)} agents  ·  ${settings.approval === 'manual' ? 'ask' : 'auto'}`;
    lines.push(
      (content >= 52 ? `${bar}  ` : '') + paint(clip(summary, content >= 52 ? content - 9 : content), 'muted'),
    );
  } else lines.push('');
  const actions = [
    stopping
      ? stopping.status === 'queued'
        ? 'Y Cancel  N Keep'
        : 'Y Stop  N Keep running'
      : runs.some((run) => run.status === 'queued' && canStop(run))
        ? 'Ctrl+X Cancel or stop'
        : view.stoppable?.size
          ? 'Ctrl+X Stop agent'
          : '',
    state?.forcePending !== undefined && !view.approvalFocused ? 'Ctrl+F Force send' : '',
    view.hasPullRequests ? 'Ctrl+L Pull requests' : '',
    'Ctrl+S Settings',
    pending ? (view.approvalFocused ? '↑↓ Choose  Y Approve  N Decline  Esc Back' : 'Ctrl+P Approvals') : '',
    question ? 'Ctrl+Q Reply' : '',
    'Ctrl+G Metrics',
    view.messages.length > 3 || view.hasOlder ? '↑↓ PgUp History' : '',
    'Ctrl+C Quit',
  ].filter(Boolean);
  lines.push(paint(clip(actions.join('  ·  '), content), 'muted'));
  return {
    ...finish(view.approvalFocused || stopping ? undefined : { row: composerRow, column: composer.column }),
    history: { offset, max },
    stops: stops.filter(({ row }) => row < rows),
  };
}
