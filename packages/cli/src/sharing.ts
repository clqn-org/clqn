import { setAgentHooks } from './agent-hooks.js';
import { type BuildResult, buildTree, detectBuild } from './collision-build.js';
import {
  canShare,
  consentPath,
  mateName,
  sharingDeclined,
  turnSharingOff,
  turnSharingOn,
  type Workspace,
  workspace,
} from './collisions.js';
import { command, git, localRepository, redactOutput } from './git.js';
import { installedRuntimes, type Runtime } from './runtimes.js';
import type { Choose, Print } from './setup.js';

// The build command this member chose, or a detected one. False when they chose to compare text only.
export const chosenBuild = async (work: Workspace): Promise<string | false | undefined> =>
  work.textOnly ? false : (work.build ?? (await detectBuild(work.root)));

interface OfferOptions {
  name?: string | undefined;
  build?: string | false | undefined;
  hooks?: boolean | undefined;
  // The plugin has no clqn workers and brings its own hooks.
  plugin?: boolean | undefined;
  fallbackName?: string | undefined;
}

// Everything a member agrees to when they turn sharing on. Must be fully readable before a yes counts.
async function sharingTerms(work: Workspace, name: string, build: string | false | undefined, options: OfferOptions) {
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
  const readers =
    visibility === 'PUBLIC'
      ? `${slug} is PUBLIC, so anyone on the internet can read them`
      : `everyone who can read ${slug ?? url} can read them`;
  const workers = options.plugin ? '' : ", except in clqn workers' task folders";
  return [
    `Teammates see you as "${name}". Your unfinished changes to tracked files are uploaded to a hidden ref on origin; ${readers}. New files stay here until you git add them${workers}.`,
    build && `To find work that breaks together, "${build}" runs on teammates' unfinished code on this machine.`,
    `${options.hooks === false || options.plugin ? '' : 'Claude Code and Codex get hooks in this clone that warn them. '}Your team's agents, and so their model providers, see the names of files being changed and lines that collide.`,
  ]
    .filter(Boolean)
    .join('\n');
}

// What a member is asked to agree to, with exactly the settings that a yes turns on.
export interface Offer {
  project: string;
  options: OfferOptions;
  work: Workspace;
  name: string;
  build: string | false | undefined;
  terms: string;
}

export async function makeOffer(project: string, options: OfferOptions = {}): Promise<Offer> {
  const work = await workspace(project);
  const name = options.name === undefined ? await defaultName(work, options.fallbackName) : mateName(options.name);
  if (!name) throw new Error('Choose the name teammates will see: clqn share on --name <name>');
  const build = options.build ?? (await chosenBuild(work));
  return { project, options, work, name, build, terms: await sharingTerms(work, name, build, options) };
}

// Turns on what was agreed to. Refuses when anything it said has changed since, such as origin or the build command.
export async function acceptOffer(offer: Offer, runtimes?: () => Promise<Runtime[]>): Promise<Enabled> {
  const { project, options, name, build, terms } = offer;
  const now = await makeOffer(project, options);
  if (now.terms !== terms) throw new Error('What would be shared has changed. Read the terms again before agreeing');
  return enableSharing(now.work, { name, build, hooks: options.hooks !== false && !options.plugin, runtimes });
}

export const defaultName = async (work: Workspace, fallback = '') =>
  work.name || mateName(await git(work.root, ['config', 'user.name']).catch(() => '')) || mateName(fallback);

export interface Enabled {
  work: Workspace;
  notes: string[];
  // Whether the build command works in a clean copy of the base branch. Undefined without a command.
  proof: Promise<BuildResult | undefined>;
  // Stops the proof, for example when sharing is turned off again.
  cancel(): void;
}

export async function enableSharing(
  current: Workspace,
  options: {
    name: string;
    build?: string | false | undefined;
    hooks?: boolean | undefined;
    runtimes?: (() => Promise<Runtime[]>) | undefined;
  },
): Promise<Enabled> {
  const { name, build, hooks = true, runtimes = installedRuntimes } = options;
  const work = await turnSharingOn(current, name, build);
  // Sharing is on from here. A problem with an agent's settings file is reported beside that, never instead of it.
  const notes = hooks
    ? await runtimes()
        .then((installed) => setAgentHooks(work, installed, true))
        .catch(() => ['Agent warnings could not be added · check .claude and .codex in this clone'])
    : [];
  const controller = new AbortController();
  const prove = async () => {
    if (!build) return undefined;
    const base = await git(work.root, ['rev-parse', `refs/remotes/origin/${work.base}^{tree}`]);
    const target = { root: work.root, commonDir: work.commonDir, command: build, consent: consentPath(work) };
    return buildTree(target, base, controller.signal);
  };
  const proof = prove();
  // Callers that do not wait for the result still must not crash on it.
  proof.catch(() => undefined);
  return { work, notes, proof, cancel: () => controller.abort() };
}

// Stops sharing before anything else, so no later problem can leave it on.
export async function disableSharing(work: Workspace): Promise<string[]> {
  let failure: unknown;
  try {
    await turnSharingOff(work);
  } catch (error) {
    failure = error;
  }
  const notes = await setAgentHooks(work, [], false).catch(() => [
    'Agent warnings could not be removed · check .claude and .codex in this clone',
  ]);
  if (failure) throw failure;
  return notes;
}

// Asks once per clone, while the chat is being set up. No is preselected, because Yes uploads work.
export async function offerSharing(input: {
  project: string;
  choose: Choose;
  print: Print;
  // Whether all of a question is on screen. Checked again when it is answered, since the terminal can shrink.
  readable?: ((question: string, choices: string[]) => boolean) | undefined;
  fallbackName?: string | undefined;
  runtimes?: (() => Promise<Runtime[]>) | undefined;
}): Promise<Enabled | undefined> {
  const { project, choose, print, readable = () => true, fallbackName, runtimes } = input;
  const work = await workspace(project).catch(() => undefined);
  if (!work || work.name || work.asked || !(await canShare(work).catch(() => false))) return undefined;
  if (!(await defaultName(work, fallbackName))) return undefined;
  const offer = await makeOffer(project, { fallbackName });
  const question = `Catch collisions with teammates before anyone commits?\n${offer.terms}`;
  const choices = ['Yes', 'No'];
  const later = () => print('Enlarge the terminal to read about collision warnings, or turn them on with Ctrl+S.');
  // Not an answer, so it is asked again another time.
  if (!readable(question, choices)) return later() as undefined;
  if ((await choose(question, choices, { selected: 1 })) !== 0) {
    await sharingDeclined(work);
    print('Collision warnings stay off. Turn them on later with Ctrl+S in the chat.');
    return undefined;
  }
  if (!readable(question, choices)) return later() as undefined;
  try {
    const enabled = await acceptOffer(offer, runtimes);
    print([`Sharing unfinished work as ${offer.name}.`, ...enabled.notes].join('\n'));
    return enabled;
  } catch (error) {
    // The chat works without this, so a failure never blocks it. Say what is true now, not what was intended.
    const on = Boolean((await workspace(project).catch(() => undefined))?.name);
    print(
      `Collision warnings are ${on ? 'on, but setup did not finish' : 'off'}. ${error instanceof Error ? error.message : 'Setup failed'}`,
    );
    return undefined;
  }
}
