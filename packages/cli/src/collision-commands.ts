import { realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { agentHook, setAgentHooks } from './agent-hooks.js';
import { installedRuntimes, type Runtime, runtimes } from './agent-session.js';
import { buildTree, detectBuild } from './collision-build.js';
import {
  type Check,
  checkCollisions,
  fetchMates,
  findMates,
  mateLabel,
  mateName,
  shareIsVisible,
  sharingWorkspace,
  turnSharingOff,
  turnSharingOn,
  type Workspace,
  workspace,
} from './collisions.js';
import { command, git, inside, localRepository, redactOutput, unusedPath } from './git.js';

type Output = (value: unknown, human: string) => void;

const ago = (time: number) => {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  return minutes < 48 * 60 ? `${Math.round(minutes / 60)}h ago` : `${Math.round(minutes / 1440)}d ago`;
};
const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? '' : 's'}`;
const indent = (text: string) => text.replace(/^/gm, '    ');

export function describeCheck(check: Check): string {
  const lines = [
    check.files.length
      ? `You (${check.name}): ${count(check.files.length, 'file')} changed`
      : `You (${check.name}): nothing unfinished`,
  ];
  if (check.unshared.length)
    lines.push(
      `  ${count(check.unshared.length, 'new file')} compared here but not shared. git add to share: ${check.unshared.slice(0, 5).join(', ')}${check.unshared.length > 5 ? '…' : ''}`,
    );
  const found = (ref: string) =>
    check.collisions
      .filter((collision) => collision.with.ref === ref)
      .map(({ kind, files, output }) =>
        kind === 'conflict'
          ? `  Conflict in ${files.join(', ')}`
          : `  Each builds alone, but not together:\n${indent(output ?? '')}`,
      );
  const main = `origin/${check.base}`;
  const withMain = found(main);
  if (withMain.length) lines.push('', main, ...withMain);
  for (const mate of check.mates) {
    const result = found(mate.ref);
    lines.push('', `${mateLabel(mate)}: ${count(mate.files.length, 'file')}, ${ago(mate.updatedAt)}`);
    if (check.files.length) lines.push(...(result.length ? result : ['  Merges cleanly']));
  }
  if (!check.mates.length) lines.push('', 'Nobody else is sharing unfinished work in this repository.');
  if (check.notes.length) lines.push('', ...check.notes.map((note) => `Note: ${note}.`));
  return lines.join('\n');
}

async function audience(work: Workspace): Promise<string> {
  const url = redactOutput(await git(work.root, ['remote', 'get-url', 'origin']));
  const slug = await localRepository(work.root).then(
    ({ repository }) => repository,
    () => undefined,
  );
  const visibility =
    slug &&
    (await command('gh', ['repo', 'view', `github.com/${slug}`, '--json', 'visibility', '--jq', '.visibility']).catch(
      () => undefined,
    ));
  return visibility === 'PUBLIC'
    ? `${url} is PUBLIC, so anyone on the internet can read them`
    : `everyone who can read ${url} can read them`;
}

async function turnOn(
  options: { name?: string; build?: string | false; hooks: boolean; yes?: boolean; path: string },
  output: Output,
) {
  const current = await workspace(options.path);
  const typed = options.name ?? current.name;
  const name = mateName(typed ?? (await git(current.root, ['config', 'user.name']).catch(() => '')) ?? '');
  if (!name) throw new Error('Choose the name teammates will see: clqn share on --name <name>');
  if (!options.yes) {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error('Sharing uploads your unfinished changes to origin. Add --yes to confirm');
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question(
      `Share your unfinished work as "${name}"?\nChanges to tracked files are uploaded to a hidden ref on origin; ${await audience(current)}.\nNew files stay on this machine until you git add them. [y/N] `,
    );
    terminal.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      output({ sharing: false }, 'Sharing stays off.');
      return;
    }
  }
  const build =
    options.build === false ? undefined : (options.build ?? current.build ?? (await detectBuild(current.root)));
  const work = await turnSharingOn(current, name, build);
  const notes = options.hooks ? await setAgentHooks(work, await installedRuntimes(), true) : [];
  const check = await checkCollisions(work);
  if (check.files.length && !check.notes.length && !(await shareIsVisible(work)))
    notes.push('Teammates may not see your work: origin pushes to a different repository than it fetches from');
  if (build) {
    // Prove the command works in a clean copy now, instead of silently skipping every comparison later.
    const base = await git(work.root, ['rev-parse', `refs/remotes/origin/${work.base}^{tree}`]);
    const built = await buildTree({ root: work.root, commonDir: work.commonDir, command: build }, base);
    notes.push(
      built.ok
        ? `Build check: ${build} · runs teammates' unfinished code on this machine`
        : `Build check is not working: ${build} fails on a clean copy of ${work.base}. Set another with --build "<command>"\n${indent(built.output)}`,
    );
  } else notes.push('Build check: off · set one with --build "<command>"');
  output(
    { sharing: true, name, build: build ?? null, notes, check },
    `Sharing as ${name}. Turn it off with clqn share off.\n${notes.join('\n')}\n\n${describeCheck(check)}`,
  );
}

async function take(who: string, options: { path?: string }, output: Output) {
  const work = await workspace('.');
  await fetchMates(work);
  const found = await findMates(work, who);
  if (!found.length) throw new Error(`Nobody called ${who} is sharing unfinished work. Run clqn check to see who is`);
  if (found.length > 1)
    throw new Error(
      `${who} has several. Choose one:\n${found.map((mate) => `  clqn take ${mate.name}/${mate.id}  ${mate.label}, ${ago(mate.updatedAt)}`).join('\n')}`,
    );
  const [mate] = found;
  const main = dirname(work.commonDir);
  const path = await unusedPath(options.path ?? join(dirname(main), `${basename(main)}-${mate!.name}`));
  if (inside(path, await realpath(work.root))) throw new Error('Choose a folder outside this checkout');
  const branches = new Set(
    (await git(work.root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n'),
  );
  let branch = `take/${mate!.name}`;
  for (let suffix = 2; branches.has(branch); suffix++) branch = `take/${mate!.name}-${suffix}`;
  await git(work.root, ['worktree', 'add', '--no-track', '-b', branch, path, mate!.commit]);
  output(
    { path, branch, commit: mate!.commit, name: mate!.name, label: mate!.label },
    `Opened ${mateLabel(mate!)} in ${path}\nBranch ${branch} has their work from ${ago(mate!.updatedAt)} as one commit. New files they have not added are missing.\nTell ${mate!.name} you are taking over; their copy is unchanged.`,
  );
}

const readInput = async () => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};

export function addCollisionCommands(program: Command, output: Output) {
  program
    .command('check')
    .description('Compare your unfinished work with your teammates’ before anyone commits')
    .option('--path <directory>', 'checkout to compare', '.')
    .action(async (options: { path: string }) => {
      const work = await sharingWorkspace(options.path);
      if (!work) {
        await workspace(options.path);
        throw new Error('This clone is not sharing unfinished work yet. Turn it on with clqn share on');
      }
      const check = await checkCollisions(work);
      output(check, describeCheck(check));
    });

  const share = program
    .command('share')
    .description('Show whether this clone shares unfinished work with teammates')
    .action(async () => {
      const work = await workspace('.');
      const on = Boolean(work.name && work.clone);
      output(
        { sharing: on, name: work.name ?? null, build: work.build ?? null },
        on
          ? `Sharing as ${work.name}. Build check: ${work.build ?? 'off'}.`
          : 'Not sharing. Turn it on with clqn share on.',
      );
    });
  share
    .command('on')
    .description('Upload changes to tracked files to a hidden ref on origin, and warn agents about collisions')
    .option('--name <name>', 'name teammates see (defaults to your Git user name)')
    .option('--build <command>', 'command that shows whether merged work builds (defaults to the project’s type check)')
    .option('--no-build', 'compare text only; never run teammates’ code')
    .option('--no-hooks', 'do not add warnings to Claude Code and Codex in this clone')
    .option('--yes', 'skip the confirmation')
    .option('--path <directory>', 'checkout to share', '.')
    .action((options) => turnOn(options, output));
  share
    .command('off')
    .description('Stop sharing, remove your work from origin, and remove the agent warnings')
    .option('--path <directory>', 'checkout to stop sharing', '.')
    .action(async (options: { path: string }) => {
      const work = await workspace(options.path);
      const notes = await setAgentHooks(work, [], false);
      await turnSharingOff(work);
      output(
        { sharing: false, notes },
        ['Stopped sharing and removed your unfinished work from origin.', ...notes].join('\n'),
      );
    });

  program
    .command('take <teammate>')
    .description('Open a teammate’s unfinished work in a new worktree')
    .option('--path <directory>', 'new folder (defaults to one beside this clone)')
    .action((who: string, options: { path?: string }) => take(who, options, output));

  program
    .command('hook <agent>', { hidden: true })
    .description('Report new collisions to a coding agent')
    .action(async (agent: string) => {
      if (!runtimes.includes(agent as Runtime)) throw new Error('Use claude or codex');
      // Nobody is watching this process, so never open a sign-in window.
      process.env.GCM_INTERACTIVE ??= 'never';
      const warning = await agentHook(await readInput());
      if (!warning) return;
      if (agent === 'claude') {
        // Exit code 2 delivers stderr to Claude, waking the session if it is idle.
        console.error(warning.text);
        process.exitCode = 2;
      } else
        console.log(
          JSON.stringify({ hookSpecificOutput: { hookEventName: warning.event, additionalContext: warning.text } }),
        );
    });
}
