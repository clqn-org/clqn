import { setAgentHooks } from './agent-hooks.js';
import { installedRuntimes, type Runtime } from './agent-session.js';
import { type BuildResult, buildTree, detectBuild } from './collision-build.js';
import {
  canShare,
  mateName,
  sharingDeclined,
  turnSharingOff,
  turnSharingOn,
  type Workspace,
  workspace,
} from './collisions.js';
import { command, git, localRepository, redactOutput } from './git.js';
import type { Choose, Print } from './setup.js';

// What a member agrees to when they turn sharing on, in words that fit a terminal prompt.
export async function sharingTerms(work: Workspace, build: string | undefined): Promise<string> {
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
  return [
    `Your unfinished changes to tracked files are uploaded to a hidden ref on origin; ${readers}. New files stay here until you git add them.`,
    build && `To find work that breaks together, "${build}" runs on teammates' unfinished code on this machine.`,
  ]
    .filter(Boolean)
    .join('\n');
}

export const defaultName = async (work: Workspace, fallback = '') =>
  work.name || mateName(await git(work.root, ['config', 'user.name']).catch(() => '')) || mateName(fallback);

export interface Enabled {
  work: Workspace;
  notes: string[];
  // Whether the build command works in a clean copy of the base branch. Undefined without a command.
  proof: Promise<BuildResult | undefined>;
}

export async function enableSharing(
  current: Workspace,
  options: {
    name: string;
    build?: string | undefined;
    hooks?: boolean | undefined;
    runtimes?: (() => Promise<Runtime[]>) | undefined;
  },
): Promise<Enabled> {
  const { name, build, hooks = true, runtimes = installedRuntimes } = options;
  const work = await turnSharingOn(current, name, build);
  const notes = hooks ? await setAgentHooks(work, await runtimes(), true) : [];
  const prove = async () => {
    if (!build) return undefined;
    const base = await git(work.root, ['rev-parse', `refs/remotes/origin/${work.base}^{tree}`]);
    return buildTree({ root: work.root, commonDir: work.commonDir, command: build }, base);
  };
  const proof = prove();
  // Callers that do not wait for the result still must not crash on it.
  proof.catch(() => undefined);
  return { work, notes, proof };
}

export async function disableSharing(work: Workspace): Promise<string[]> {
  const notes = await setAgentHooks(work, [], false);
  await turnSharingOff(work);
  return notes;
}

// Asks once per clone, while the chat is being set up. No is preselected, because Yes uploads work.
export async function offerSharing(input: {
  project: string;
  choose: Choose;
  print: Print;
  fallbackName?: string | undefined;
  runtimes?: (() => Promise<Runtime[]>) | undefined;
}): Promise<Enabled | undefined> {
  const { project, choose, print, fallbackName, runtimes } = input;
  const work = await workspace(project).catch(() => undefined);
  if (!work || work.name || work.asked || !(await canShare(work).catch(() => false))) return undefined;
  const name = await defaultName(work, fallbackName);
  if (!name) return undefined;
  const build = await detectBuild(work.root);
  const question = `Catch collisions with teammates before anyone commits?\n${await sharingTerms(work, build)}`;
  if ((await choose(question, ['Yes', 'No'], { selected: 1 })) !== 0) {
    await sharingDeclined(work);
    print('Collision warnings stay off. Turn them on later with Ctrl+S in the chat.');
    return undefined;
  }
  try {
    const enabled = await enableSharing(work, { name, build, runtimes });
    print([`Sharing unfinished work as ${name}.`, ...enabled.notes].join('\n'));
    return enabled;
  } catch (error) {
    // The chat works without this, so a failure never blocks it.
    print(`Collision warnings are off. ${error instanceof Error ? error.message : 'Setup failed'}`);
    return undefined;
  }
}
