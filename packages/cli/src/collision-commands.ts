import { createHash, randomBytes } from 'node:crypto';
import { readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { agentHook } from './agent-hooks.js';
import {
  type Check,
  checkCollisions,
  fetchMates,
  findMates,
  mateLabel,
  sharingWorkspace,
  type Workspace,
  workspace,
} from './collisions.js';
import { git, gitFields, inside, unusedPath } from './git.js';
import { type Runtime, runtimes } from './runtimes.js';
import { acceptOffer, disableSharing, makeOffer, type Offer } from './sharing.js';
import { plain } from './text.js';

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
      `  ${count(check.unshared.length, 'new file')} compared here but not shared. git add to share: ${plain(check.unshared.slice(0, 5).join(', '))}${check.unshared.length > 5 ? '…' : ''}`,
    );
  const found = (ref: string) =>
    check.collisions
      .filter((collision) => collision.with.ref === ref)
      .map(({ kind, files, output }) =>
        kind === 'conflict'
          ? `  Conflict in ${plain(files.join(', '))}`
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

interface ShareOptions {
  name?: string;
  build?: string | false;
  hooks?: boolean;
  agree?: string;
  path: string;
}

const agreementLifetime = 60 * 60 * 1000;
const agreementPath = (work: Workspace) => join(work.commonDir, 'clqn-agreement.json');
const digest = (terms: string) => createHash('sha256').update(terms).digest('hex');

// Someone acting for a person, such as a coding agent, agrees with a code that exists only once these terms were
// printed for this clone. It works once, for an hour, and for nothing else.
async function printableAgreement(offer: Offer): Promise<string> {
  const code = randomBytes(4).toString('hex');
  const agreement = JSON.stringify({ code, terms: digest(offer.terms), at: Date.now() });
  await writeFile(agreementPath(offer.work), agreement, { mode: 0o600 });
  return code;
}

async function agreed(offer: Offer, code: string): Promise<boolean> {
  const path = agreementPath(offer.work);
  const saved = await readFile(path, 'utf8').then(
    (text) => JSON.parse(text) as { code: string; terms: string; at: number },
    () => undefined,
  );
  if (!saved || saved.code !== code) return false;
  await rm(path, { force: true });
  return saved.terms === digest(offer.terms) && Date.now() - saved.at < agreementLifetime;
}

async function turnOn(options: ShareOptions, plugin: boolean, output: Output) {
  const offer = await makeOffer(options.path, { ...options, plugin });
  const { name, build, terms } = offer;
  if (!options.agree || !(await agreed(offer, options.agree))) {
    if (!process.stdin.isTTY || !process.stdout.isTTY)
      throw new Error(
        `Sharing is still off. Show these terms to the person whose work this is, and ask them first:\n${terms}\nOnly after they say yes, run the same command with --agree ${await printableAgreement(offer)}`,
      );
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await terminal.question(
      `Share your unfinished work?\n${terms}\n${build ? 'Use --no-build to skip building.\n' : ''}Continue? [y/N] `,
    );
    terminal.close();
    if (!/^y(es)?$/i.test(answer.trim())) {
      output({ sharing: false }, 'Sharing stays off.');
      return;
    }
  }
  const { work, notes, proof } = await acceptOffer(offer);
  const check = await checkCollisions(work);
  // Prove the command works in a clean copy now, instead of silently skipping every comparison later.
  const built = await proof;
  if (!built) notes.push('Build check: off · set one with --build "<command>"');
  else
    notes.push(
      built.ok
        ? `Build check: ${build} · runs teammates' unfinished code on this machine`
        : `Build check is not working: ${build} fails on a clean copy of ${work.base}. Set another with --build "<command>"\n${indent(built.output)}`,
    );
  output(
    { sharing: true, name, build: build || null, notes, check },
    `Sharing as ${name}. Turn it off with clqn share off.\n${notes.join('\n')}\n\n${describeCheck(check)}`,
  );
}

async function pickMate(work: Workspace, who: string, command: string) {
  const found = await findMates(work, who);
  if (!found.length) throw new Error(`Nobody called ${who} is sharing unfinished work. Run clqn check to see who is`);
  if (found.length > 1)
    throw new Error(
      `${who} has several. Choose one:\n${found.map((mate) => `  clqn ${command} ${mate.name}/${mate.id}  ${mate.label}, ${ago(mate.updatedAt)}`).join('\n')}`,
    );
  return found[0]!;
}

// Shows a teammate's changes without anyone having to put a file name into a shell command.
async function showDiff(who: string, options: { all?: boolean }, output: Output) {
  const work = await sharingWorkspace('.');
  if (!work) throw new Error('This clone is not sharing unfinished work yet. Turn it on with clqn share on');
  // Only the file names matter here, so nothing is built.
  const { files: mine } = await checkCollisions({ ...work, build: undefined }, { maxFetchAge: 10_000 });
  const mate = await pickMate(work, who, 'diff');
  const range = `refs/remotes/origin/${work.base}...${mate.commit}`;
  const theirs = await gitFields(work.root, ['diff', '--name-only', '--no-renames', '-z', range]);
  const files = options.all ? theirs : theirs.filter((file) => mine.includes(file));
  const diff = files.length
    ? await git(work.root, [
        '--literal-pathspecs',
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        range,
        ...(options.all ? [] : ['--', ...files]),
      ])
    : '';
  output(
    { name: mate.name, label: mate.label, files, diff },
    diff || `You and ${mateLabel(mate)} are not changing the same files. Add --all to see everything they changed.`,
  );
}

async function take(who: string, options: { path?: string }, output: Output) {
  const work = await workspace('.');
  await fetchMates(work);
  const mate = await pickMate(work, who, 'take');
  const main = dirname(work.commonDir);
  const path = await unusedPath(options.path ?? join(dirname(main), `${basename(main)}-${mate.name}`));
  if (inside(path, await realpath(work.root))) throw new Error('Choose a folder outside this checkout');
  const branches = new Set(
    (await git(work.root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n'),
  );
  let branch = `take/${mate.name}`;
  for (let suffix = 2; branches.has(branch); suffix++) branch = `take/${mate.name}-${suffix}`;
  await git(work.root, ['worktree', 'add', '--no-track', '-b', branch, path, mate.commit]);
  output(
    { path, branch, commit: mate.commit, name: mate.name, label: mate.label },
    `Opened ${mateLabel(mate)} in ${path}\nBranch ${branch} has their work from ${ago(mate.updatedAt)} as one commit. New files they have not added are missing.\nTell ${mate.name} you are taking over; their copy is unchanged.`,
  );
}

const readInput = async () => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
};

// A plugin carries the same commands, without the hooks that personal settings files would add.
export function addCollisionCommands(program: Command, output: Output, plugin = false) {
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
  const choices = (command: Command) => {
    command
      .option('--name <name>', 'name teammates see (defaults to your Git user name)')
      .option(
        '--build <command>',
        'command that shows whether merged work builds (defaults to the project’s type check)',
      )
      .option('--no-build', 'compare text only; never run teammates’ code')
      .option('--path <directory>', 'checkout to share', '.');
    return plugin
      ? command
      : command.option('--no-hooks', 'do not add warnings to Claude Code and Codex in this clone');
  };
  choices(share.command('terms'))
    .description('Show what turning sharing on would upload and run, without changing anything')
    .action(async (options: ShareOptions) => {
      const offer = await makeOffer(options.path, { ...options, plugin });
      const { name, build, terms } = offer;
      const code = await printableAgreement(offer);
      output({ name, build: build || null, terms, code }, `${terms}\nTo agree: clqn share on --agree ${code}`);
    });
  choices(share.command('on'))
    .description('Upload changes to tracked files to a hidden ref on origin, and warn agents about collisions')
    .option('--agree <code>', 'the code that clqn share terms prints, instead of answering a question')
    .action((options: ShareOptions) => turnOn(options, plugin, output));
  share
    .command('off')
    .description('Stop sharing, remove your work from origin, and remove the agent warnings')
    .option('--path <directory>', 'checkout to stop sharing', '.')
    .action(async (options: { path: string }) => {
      const work = await workspace(options.path);
      const notes = await disableSharing(work);
      output(
        { sharing: false, notes },
        ['Stopped sharing and removed your unfinished work from origin.', ...notes].join('\n'),
      );
    });

  program
    .command('diff <teammate>')
    .description('Show a teammate’s unfinished changes to the files you are both changing')
    .option('--all', 'show all of their changes')
    .action((who: string, options: { all?: boolean }) => showDiff(who, options, output));

  program
    .command('take <teammate>')
    .description('Open a teammate’s unfinished work in a new worktree')
    .option('--path <directory>', 'new folder (defaults to one beside this clone)')
    .action((who: string, options: { path?: string }) => take(who, options, output));

  program
    .command('hook <agent>', { hidden: true })
    .description('Answer a coding agent’s hook event')
    .option('--introduce', 'mention clqn once in a repository where it is off')
    .action(async (agent: string, options: { introduce?: boolean }) => {
      if (!runtimes.includes(agent as Runtime)) throw new Error('Use claude or codex');
      // Nobody is watching this process, so never open a sign-in window.
      process.env.GCM_INTERACTIVE ??= 'never';
      const reply = await agentHook(agent as Runtime, await readInput(), options);
      if (reply?.answer) console.log(JSON.stringify(reply.answer));
      if (reply?.wake) {
        console.error(reply.wake);
        process.exitCode = 2;
      }
    });
}
