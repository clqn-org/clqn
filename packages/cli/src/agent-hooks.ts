import { createHash, randomUUID } from 'node:crypto';
import {
  access,
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { personReplied } from './agreement.js';
import {
  canShare,
  checkCollisions,
  collisionKeys,
  collisionWarning,
  readLatest,
  running,
  sharingWorkspace,
  unfinishedNote,
  unfinishedWork,
  type Workspace,
  workspace,
} from './collisions.js';
import { gitResult } from './git.js';
import { stopEdit } from './pre-edit.js';
import { type Runtime, runtimeNames, runtimes } from './runtimes.js';

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};

// Personal, project-level files. Both agents also read them from the main checkout when run in a linked worktree.
const files: Record<Runtime, string> = { claude: '.claude/settings.local.json', codex: '.codex/hooks.json' };
const marker = 'clqn hook ';

export type Handler = Json & { type: 'command'; command: string };

// What each agent runs, and when. Shared by personal settings files and the plugins, which start clqn differently.
export function hookGroups(runtime: Runtime, handler: Handler) {
  const edits = 'Edit|Write|MultiEdit';
  // These hold the agent up, so they only read what an earlier check found.
  const quick = { ...handler, timeout: 15 };
  // These compare, fetch, and build beside the agent. Claude Code also wakes an idle session, so a collision in the
  // last edit is not left for the next prompt.
  const background = { ...handler, timeout: 600, ...(runtime === 'claude' ? { asyncRewake: true } : { async: true }) };
  return {
    SessionStart: [{ hooks: [quick] }],
    UserPromptSubmit: [{ hooks: [background] }],
    PreToolUse: [{ matcher: edits, hooks: [quick] }],
    PostToolUse: [{ matcher: `${edits}|NotebookEdit|AskUserQuestion`, hooks: [background] }],
  };
}

const withoutOurs = (groups: unknown) =>
  (Array.isArray(groups) ? groups : []).flatMap((group) => {
    const { hooks } = object(group);
    if (!Array.isArray(hooks)) return [group];
    const kept = hooks.filter((hook) => !String(object(hook).command ?? '').startsWith(marker));
    return kept.length ? [{ ...object(group), hooks: kept }] : [];
  });

async function readSettings(path: string): Promise<Json | undefined> {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (text === undefined) return undefined;
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Not a settings object');
  return value as Json;
}

const mainCheckout = (work: Workspace) => (basename(work.commonDir) === '.git' ? dirname(work.commonDir) : work.root);

// Adds or removes clqn's hooks and leaves every other setting alone. Returns what happened for each agent.
export async function setAgentHooks(work: Workspace, installed: Runtime[], on: boolean): Promise<string[]> {
  const root = mainCheckout(work);
  const notes: string[] = [];
  for (const runtime of runtimes) {
    const path = join(root, files[runtime]);
    if (on && !installed.includes(runtime)) continue;
    let settings: Json | undefined;
    try {
      settings = await readSettings(path);
    } catch {
      notes.push(`${runtimeNames[runtime]} warnings unchanged · could not read ${files[runtime]}`);
      continue;
    }
    if (!settings && !on) continue;
    const hooks = object(settings?.hooks);
    const next: Json = {};
    for (const [event, groups] of Object.entries(hooks)) {
      const kept = withoutOurs(groups);
      if (kept.length || !Array.isArray(groups)) next[event] = Array.isArray(groups) ? kept : groups;
    }
    // Only touch a file to add clqn's hooks or to take them out again.
    if (!on && JSON.stringify(next) === JSON.stringify(hooks)) continue;
    const reason = await untouchable(root, files[runtime]);
    if (reason) {
      notes.push(
        `${files[runtime]} ${reason}, so clqn left it alone${on ? '' : `. Remove "${marker}${runtime}" from it`}`,
      );
      continue;
    }
    if (on) {
      const groups = hookGroups(runtime, { type: 'command', command: `${marker}${runtime}` });
      for (const [event, added] of Object.entries(groups))
        next[event] = [...((next[event] as unknown[] | undefined) ?? []), ...added];
      await ignore(work, root, files[runtime]);
    }
    const { hooks: _, ...rest } = settings ?? {};
    const result = Object.keys(next).length ? { ...rest, hooks: next } : rest;
    if (!Object.keys(result).length) await rm(path, { force: true });
    else {
      await mkdir(dirname(path), { recursive: true });
      // Replaced in one step, so an interruption cannot leave half a settings file.
      const draft = `${path}.${randomUUID()}.tmp`;
      await writeFile(draft, `${JSON.stringify(result, null, 2)}\n`);
      await rename(draft, path);
    }
    if (on)
      notes.push(
        runtime === 'codex'
          ? 'Codex warnings on · open /hooks in Codex once to trust them'
          : 'Claude Code warnings on · start a new session if one is open',
      );
  }
  return notes;
}

// Settings shared through Git or a link belong to more than this clone.
async function untouchable(root: string, file: string): Promise<string | undefined> {
  const tracked = await gitResult(root, ['ls-files', '--error-unmatch', '--', file], undefined, { allow: [1] });
  if (tracked.code === 0) return 'is committed';
  for (const path of [dirname(file), file])
    if ((await lstat(join(root, path)).catch(() => undefined))?.isSymbolicLink()) return 'is a link';
  return undefined;
}

// Keeps a personal settings file out of commits, through this clone's own exclude list.
async function ignore(work: Workspace, root: string, file: string) {
  if ((await gitResult(root, ['check-ignore', '--quiet', '--', file], undefined, { allow: [1] })).code === 0) return;
  await mkdir(join(work.commonDir, 'info'), { recursive: true });
  await appendFile(join(work.commonDir, 'info', 'exclude'), `\n/${file}\n`);
}

const lockLifetime = 15 * 60 * 1000;
// Checks this close together reuse one fetch, for example when the plugin and the terminal app both added hooks.
const hookFetch = 10_000;

// One check at a time per worktree. Edits made meanwhile ask the running one to look again.
async function alone(directory: string, event: string, task: () => Promise<void>) {
  const lock = join(directory, 'hook.lock');
  const again = join(directory, 'hook.again');
  await mkdir(directory, { recursive: true });
  const held = await stat(lock).catch(() => undefined);
  if (held) {
    const [owner, handling] = (await readFile(lock, 'utf8').catch(() => '')).split(' ');
    // Agents end hooks along with a session, so a lock can outlive its owner.
    if (Date.now() - held.mtimeMs > lockLifetime || (owner && !running(Number(owner)))) await rm(lock, { force: true });
    // The same event reached clqn twice.
    else if (handling === event) return;
  }
  try {
    await writeFile(lock, `${process.pid} ${event}`, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    await writeFile(again, '');
    return;
  }
  try {
    do {
      await rm(again, { force: true });
      await utimes(lock, new Date(), new Date());
      await task();
    } while (
      await access(again).then(
        () => true,
        () => false,
      )
    );
  } finally {
    await rm(lock, { force: true });
  }
}

type Told = Record<string, string[]>;

// Compares this checkout with everyone's. Returns a warning about what this session has not heard yet.
async function newCollisions(event: Json, cwd: string): Promise<string | undefined> {
  const work = await sharingWorkspace(cwd);
  if (!work) return undefined;
  const directory = join(work.gitDir, 'clqn');
  const toldPath = join(directory, 'told.json');
  const session = createHash('sha256')
    .update(String(event.session_id ?? ''))
    .digest('hex')
    .slice(0, 16);
  // Edits made during a check can turn up more, so one run can have several.
  const found: string[] = [];
  const id = createHash('sha256').update(JSON.stringify(event)).digest('hex').slice(0, 16);
  await alone(directory, id, async () => {
    const { collisions, base } = await checkCollisions(work, { maxFetchAge: hookFetch });
    const told = await readFile(toldPath, 'utf8').then(
      (saved) => object(JSON.parse(saved)) as Told,
      () => ({}) as Told,
    );
    const known = new Set(told[session]);
    const fresh = collisions.filter((collision) => collisionKeys(collision).some((key) => !known.has(key)));
    if (fresh.length) found.push(collisionWarning(fresh, base));
    // Remember only what is still colliding, so a collision that comes back is reported again.
    delete told[session];
    const recent = Object.entries(told).slice(-19);
    await writeFile(
      toldPath,
      JSON.stringify(Object.fromEntries([...recent, [session, collisions.flatMap(collisionKeys)]])),
    );
  });
  return found.length ? found.join('\n\n') : undefined;
}

const stoppedLifetime = 2 * 24 * 60 * 60 * 1000;

// Tells a new session what others are changing. In a repository where clqn is off, a plugin mentions itself once.
async function sessionStart(cwd: string, introduce: boolean): Promise<Json | undefined> {
  const work = await sharingWorkspace(cwd);
  if (work) {
    const stopped = join(work.gitDir, 'clqn', 'stopped');
    for (const name of await readdir(stopped).catch(() => [] as string[])) {
      const path = join(stopped, name);
      const made = await stat(path).catch(() => undefined);
      if (made && Date.now() - made.mtimeMs > stoppedLifetime) await rm(path, { force: true });
    }
    const latest = await readLatest(work);
    const note = latest && unfinishedNote(unfinishedWork({ ...latest, files: [] }));
    return note ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: note } } : undefined;
  }
  if (!introduce) return undefined;
  const found = await workspace(cwd).catch(() => undefined);
  if (!found || found.asked || !(await canShare(found).catch(() => false))) return undefined;
  const introduced = await writeFile(join(found.commonDir, 'clqn-introduced'), '', { flag: 'wx' }).then(
    () => false,
    () => true,
  );
  if (introduced) return undefined;
  return {
    systemMessage:
      'clqn can warn your agent when your work collides with a teammate’s, before anyone commits. It is off in this repository. Ask “set up clqn” to see what it shares and turn it on.',
  };
}

export interface HookReply {
  // Printed as the hook's JSON answer.
  answer?: Json;
  // Delivered by exiting with code 2, which wakes an idle Claude Code session.
  wake?: string;
}

// Handles one event from an agent. A problem in clqn never holds an agent up or fails its edit.
export async function agentHook(
  runtime: Runtime,
  input: string,
  options: { cwd?: string; introduce?: boolean } = {},
): Promise<HookReply | undefined> {
  try {
    return await answer(runtime, input, options);
  } catch (error) {
    if (process.env.CLQN_VERBOSE) throw error;
    return undefined;
  }
}

async function answer(
  runtime: Runtime,
  input: string,
  options: { cwd?: string; introduce?: boolean },
): Promise<HookReply | undefined> {
  // clqn's own workers hear about collisions from the chat that runs them.
  if (process.env.CLQN_AGENT_PROFILE !== undefined) return undefined;
  const event = object(JSON.parse(input));
  const cwd = typeof event.cwd === 'string' ? event.cwd : (options.cwd ?? process.cwd());
  const hookEventName = String(event.hook_event_name ?? '');
  if (hookEventName === 'SessionStart') {
    const started = await sessionStart(cwd, options.introduce ?? false);
    return started && { answer: started };
  }
  if (hookEventName === 'PreToolUse') {
    const permissionDecisionReason = await stopEdit(event, cwd);
    if (!permissionDecisionReason) return undefined;
    return { answer: { hookSpecificOutput: { hookEventName, permissionDecision: 'deny', permissionDecisionReason } } };
  }
  // Turning sharing on for someone takes a reply from them, typed or picked.
  const picked = event.tool_name === 'AskUserQuestion';
  if (picked || hookEventName === 'UserPromptSubmit') await personReplied(cwd);
  if (picked) return undefined;
  const warning = await newCollisions(event, cwd);
  if (!warning) return undefined;
  if (runtime === 'claude') return { wake: warning };
  return { answer: { hookSpecificOutput: { hookEventName, additionalContext: warning } } };
}
