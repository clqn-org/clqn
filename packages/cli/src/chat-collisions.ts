import { detectBuild } from './collision-build.js';
import { type CollisionWatch, watchCollisions } from './collision-watch.js';
import { type Unfinished, unfinishedWork, workspace } from './collisions.js';
import { comparePullRequests, type OpenRequest } from './pull-request-collisions.js';
import { defaultName, disableSharing, type Enabled, enableSharing } from './sharing.js';

// What one open chat knows about everyone's unfinished work: the project checkout's own collisions, who is changing
// what, and which pull requests cannot be merged together.
export interface ChatCollisions {
  // Undefined until known, and outside a clone that can be compared.
  enabled(): boolean | undefined;
  // Resolves with a short notice.
  set(on: boolean): Promise<string>;
  status(): string | undefined;
  unfinished(): Unfinished[];
  // Starts comparing open pull requests in this order, at most once a minute unless they change.
  compare(requests: OpenRequest[]): void;
  comparing(): boolean;
  // Undefined when a request has not been compared.
  requestCollisions(headSha: string): string[] | undefined;
  stop(): void;
}

const compareInterval = 60_000;

export function chatCollisions(options: {
  project: string;
  // From setup, when the member just turned sharing on.
  enabled?: Enabled | undefined;
  fallbackName?: string | undefined;
  watch?: CollisionWatch;
  compareRequests?: typeof comparePullRequests;
  now?: () => number;
}): ChatCollisions {
  const { project, now = Date.now, compareRequests = comparePullRequests } = options;
  const controller = new AbortController();
  const watch = options.watch ?? watchCollisions({ cwd: project });
  let enabled: boolean | undefined;
  let problem: string | undefined;
  let compared = new Map<string, string[]>();
  let comparing = false;
  let last: { requests: string; at: number } | undefined;

  void workspace(project, controller.signal).then(
    (work) => {
      enabled ??= Boolean(work.name && work.clone);
    },
    () => undefined,
  );
  function prove({ proof, work }: Enabled) {
    problem = undefined;
    void proof.then(
      (result) => {
        if (result && !result.ok)
          problem = `"${work.build}" fails on a clean copy · set another: clqn share on --build`;
      },
      () => undefined,
    );
  }
  if (options.enabled) prove(options.enabled);

  return {
    enabled: () => enabled,
    async set(on) {
      const work = await workspace(project);
      if (on) {
        const name = await defaultName(work, options.fallbackName);
        if (!name) throw new Error('Choose a name first: clqn share on --name <name>');
        const result = await enableSharing(work, { name, build: work.build ?? (await detectBuild(work.root)) });
        prove(result);
        enabled = true;
        void watch.refresh();
        return [`Collisions on · sharing as ${name}`, ...result.notes].join(' · ');
      }
      problem = undefined;
      enabled = false;
      await disableSharing(work);
      void watch.refresh();
      return 'Collisions off · your unfinished work was removed from origin';
    },
    status: () => (enabled === false ? undefined : (watch.status() ?? problem)),
    unfinished: () => unfinishedWork(watch.latest()),
    compare(requests) {
      const key = requests
        .map(({ headSha }) => headSha)
        .sort()
        .join();
      if (comparing || controller.signal.aborted || !requests.length) return;
      if (last?.requests === key && now() - last.at < compareInterval) return;
      comparing = true;
      last = { requests: key, at: now() };
      const report = (headSha: string, collisions: string[]) => void compared.set(headSha, collisions);
      void compareRequests(project, requests, controller.signal, report).then(
        (result) => {
          compared = result;
          comparing = false;
        },
        () => {
          comparing = false;
        },
      );
    },
    comparing: () => comparing,
    requestCollisions: (headSha) => compared.get(headSha),
    stop() {
      controller.abort();
      watch.stop();
    },
  };
}
