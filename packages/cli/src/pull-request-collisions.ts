import {
  alreadyIncludes,
  compareWork,
  fetchBase,
  fetchMates,
  listMates,
  type Mate,
  mateLabel,
  workspace,
} from './collisions.js';
import { git, localRepository } from './git.js';
import { clip, plain } from './text.js';

export interface OpenRequest {
  number: number;
  title: string;
  headSha: string;
  branch: string;
  baseBranch: string;
  // The GitHub repository, as owner/name.
  slug: string;
}

export interface RequestResult {
  collisions: string[];
  // What could not be compared, so nobody reads a gap as an all-clear.
  unchecked: string[];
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
  finished?: (headSha: string, result: RequestResult) => void,
): Promise<Map<string, RequestResult>> {
  const found = await workspace(project, signal);
  const sharing = Boolean(found.name && found.clone);
  // Building runs code and unfinished work is private to those who share. Comparing published text needs neither.
  const work = sharing ? found : { ...found, build: undefined };
  await fetchBase(work, ['+refs/heads/clqn/*:refs/remotes/origin/clqn/*'], signal);
  if (sharing) await fetchMates(work, 15_000, signal);
  const here = await localRepository(project, signal).then(
    ({ repository }) => repository,
    () => undefined,
  );

  const result = new Map<string, RequestResult>();
  const report = (headSha: string, entry: RequestResult) => {
    result.set(headSha, entry);
    finished?.(headSha, entry);
  };
  const heads: (OpenRequest & { tree: string })[] = [];
  const missing: OpenRequest[] = [];
  for (const request of requests) {
    if (here && request.slug.toLowerCase() !== here)
      report(request.headSha, { collisions: [], unchecked: [`this request is in ${plain(request.slug)}`] });
    else if (request.baseBranch !== work.base)
      report(request.headSha, { collisions: [], unchecked: [`this request targets ${plain(request.baseBranch)}`] });
    else {
      const tree = await git(work.root, ['rev-parse', '--verify', `${request.headSha}^{tree}`], signal).catch(
        () => undefined,
      );
      signal?.throwIfAborted();
      if (tree) heads.push({ ...request, tree });
      else {
        missing.push(request);
        report(request.headSha, { collisions: [], unchecked: ['its latest commit is not on origin yet'] });
      }
    }
  }
  const mates: Mate[] = [];
  for (const mate of sharing ? await listMates(work, signal) : []) {
    // A worker's last snapshot is usually what its pull request was made from, or older. Only what was added to the
    // branch after that is more unfinished work.
    const head = heads.find(({ branch }) => branch === mate.branch);
    if (head) {
      const made = await git(work.root, ['show', '--no-patch', '--format=%ct', head.headSha], signal);
      if (mate.updatedAt <= Number(made) * 1000) continue;
      if (await alreadyIncludes(work, { commit: head.headSha, tree: head.tree }, mate.commit, signal)) continue;
    }
    mates.push(mate);
  }
  const base = `refs/remotes/origin/${work.base}`;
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
      ...mates
        .filter(({ branch }) => branch !== head.branch)
        .map((mate) => ({ commit: mate.commit, name: mate.name, who: `${mateLabel(mate)}, unfinished` })),
    ];
    const collisions: string[] = [];
    const unchecked = missing.map((request) => `#${request.number} is not on origin yet`);
    if (!work.build) unchecked.push(sharing ? 'builds, without a build command' : 'builds, while collisions are off');
    for (const other of others) {
      const comparison = await compareWork(work, mine, other, signal);
      if (comparison?.kind === 'conflict') collisions.push(`Conflicts with ${other.who} in ${files(comparison.files)}`);
      else if (comparison?.kind === 'build')
        collisions.push(`Breaks the build with ${other.who}: ${plain(comparison.output.split('\n')[0] ?? '')}`);
      else if (comparison && !unchecked.includes(comparison.reason)) unchecked.push(comparison.reason);
    }
    report(head.headSha, { collisions, unchecked });
  }
  return result;
}
