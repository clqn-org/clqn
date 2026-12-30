import { type CollisionWatch, watchCollisions } from './collision-watch.js';
import { type Unfinished, unfinishedWork, workspace } from './collisions.js';
import { comparePullRequests, type OpenRequest, type RequestResult } from './pull-request-collisions.js';
import { acceptOffer, disableSharing, type Enabled, makeOffer, type Offer } from './sharing.js';

// What one open chat knows about everyone's unfinished work: the project checkout's own collisions, who is changing
// what, and which pull requests cannot be merged together.
export interface ChatCollisions {
  // Undefined until known, and outside a clone that can be compared.
  enabled(): boolean | undefined;
  // What turning it on would do, to show before asking. A yes to it goes to turnOn unchanged.
  offer(): Promise<Offer>;
  // Both resolve with a short notice.
  turnOn(offer: Offer): Promise<string>;
  turnOff(): Promise<string>;
  status(): string | undefined;
  unfinished(): Unfinished[];
  // Starts comparing open pull requests in this order, at most once a minute unless they change.
  compare(requests: OpenRequest[]): void;
  comparing(): boolean;
  // Undefined when a request has not been compared.
  requestCollisions(headSha: string): RequestResult | undefined;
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
  const watch = options.watch ?? watchCollisions({ cwd: project });
  // Everything started under one answer to "share?" ends when that answer changes or the chat closes.
  let consent = new AbortController();
  let stopped = false;
  let enabled: boolean | undefined;
  let problem: string | undefined;
  let proving: Enabled | undefined;
  let compared = new Map<string, RequestResult>();
  let comparing = false;
  let last: { requests: string; at: number } | undefined;

  // Git's configuration decides, whatever this chat last tried to do.
  async function readEnabled() {
    enabled = await workspace(project).then(
      (work) => Boolean(work.name && work.clone),
      () => undefined,
    );
  }
  void readEnabled();

  function endConsent() {
    consent.abort();
    consent = new AbortController();
    proving?.cancel();
    proving = undefined;
    problem = undefined;
    compared = new Map();
    comparing = false;
    last = undefined;
    watch.reset();
  }

  function prove(result: Enabled) {
    proving = result;
    void result.proof.then(
      (built) => {
        if (proving === result && built && !built.ok)
          problem = `"${result.work.build}" fails on a clean copy · set another: clqn share on --build`;
      },
      () => undefined,
    );
  }
  if (options.enabled) prove(options.enabled);

  async function change(apply: () => Promise<string[]>) {
    endConsent();
    try {
      return (await apply()).join(' · ');
    } finally {
      await readEnabled();
      void watch.refresh();
    }
  }

  return {
    enabled: () => enabled,
    offer: () => makeOffer(project, { fallbackName: options.fallbackName }),
    turnOn: (offer) =>
      change(async () => {
        const result = await acceptOffer(offer);
        if (stopped) result.cancel();
        else prove(result);
        return [`Collisions on · sharing as ${offer.name}`, ...result.notes];
      }),
    turnOff: () =>
      change(async () => [
        'Collisions off · your unfinished work was removed from origin',
        ...(await disableSharing(await workspace(project))),
      ]),
    status: () => (enabled === false ? undefined : (watch.status() ?? problem)),
    unfinished: () => (enabled === false ? [] : unfinishedWork(watch.latest())),
    compare(requests) {
      const key = requests
        .map(({ headSha }) => headSha)
        .sort()
        .join();
      if (comparing || stopped || !requests.length) return;
      const same = last?.requests === key;
      if (same && now() - last!.at < compareInterval) return;
      // Answers about a different set of requests would be out of date.
      if (!same) compared = new Map();
      comparing = true;
      last = { requests: key, at: now() };
      const { signal } = consent;
      const current = () => !signal.aborted && !stopped;
      const report = (headSha: string, result: RequestResult) => {
        if (current()) compared.set(headSha, result);
      };
      void compareRequests(project, requests, signal, report).then(
        (result) => {
          if (!current()) return;
          compared = result;
          comparing = false;
        },
        () => {
          if (current()) comparing = false;
        },
      );
    },
    comparing: () => comparing,
    requestCollisions: (headSha) => compared.get(headSha),
    stop() {
      stopped = true;
      consent.abort();
      proving?.cancel();
      watch.stop();
    },
  };
}
