import { compareWork, fetchMates, listMates, mateLabel, type Workspace, workspace } from './collisions.js';
import { git } from './git.js';
import { clip, plain } from './text.js';

export interface OpenRequest {
  number: number;
  title: string;
  headSha: string;
}

const shownFiles = 3;
const files = (names: string[]) =>
  plain(
    names.slice(0, shownFiles).join(', ') + (names.length > shownFiles ? ` and ${names.length - shownFiles} more` : ''),
  );

// Each pull request's own checks run against the base branch alone. This finds the ones that pass by themselves but
// cannot be merged together, or that would collide with work nobody has committed yet.
export async function comparePullRequests(
  project: string,
  requests: OpenRequest[],
  signal?: AbortSignal,
  // Called as each request is finished, in the order given. Builds can make the whole round slow.
  finished?: (headSha: string, collisions: string[]) => void,
): Promise<Map<string, string[]>> {
  const work = await workspace(project, signal);
  await git(
    work.root,
    [
      'fetch',
      '--quiet',
      '--no-tags',
      '--no-write-fetch-head',
      'origin',
      '+refs/heads/clqn/*:refs/remotes/origin/clqn/*',
    ],
    signal,
  );
  await fetchMates(work, 15_000, signal);
  const heads: (OpenRequest & { tree: string })[] = [];
  for (const request of requests) {
    const tree = await git(work.root, ['rev-parse', '--verify', `${request.headSha}^{tree}`], signal).catch(
      () => undefined,
    );
    signal?.throwIfAborted();
    // A head that is not on origin's task branches yet is compared on a later round.
    if (tree) heads.push({ ...request, tree });
  }
  const mates = work.name ? await listMates(work, signal) : [];
  const base = `refs/remotes/origin/${work.base}`;
  const result = new Map<string, string[]>();
  for (const head of heads) {
    const mine = { commit: head.headSha, tree: head.tree, name: `#${head.number}` };
    const others = [
      { commit: base, name: work.base, who: work.base },
      ...heads
        .filter((other) => other !== head)
        .map((other) => ({
          commit: other.headSha,
          name: `#${other.number}`,
          who: `#${other.number} ${clip(plain(other.title), 40)}`,
        })),
      // A worker's last snapshot is what its pull request was made from.
      ...mates
        .filter(({ label }) => !heads.some(({ title }) => clip(plain(title), 80) === label))
        .map((mate) => ({ commit: mate.commit, name: mate.name, who: `${mateLabel(mate)}, unfinished` })),
    ];
    const lines: string[] = [];
    for (const other of others) {
      const found = await compareWork(withoutBuildUnlessSharing(work), mine, other, signal);
      if (found?.kind === 'conflict') lines.push(`Conflicts with ${other.who} in ${files(found.files)}`);
      else if (found?.kind === 'build')
        lines.push(`Breaks the build with ${other.who}: ${plain(found.output.split('\n')[0] ?? '')}`);
    }
    result.set(head.headSha, lines);
    finished?.(head.headSha, lines);
  }
  return result;
}

// Building runs code, so it follows the member's choice to share. Comparing text needs no permission.
const withoutBuildUnlessSharing = (work: Workspace): Workspace => (work.name ? work : { ...work, build: undefined });
