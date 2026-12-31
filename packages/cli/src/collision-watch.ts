import {
  type Check,
  type Collision,
  checkCollisions,
  collisionKeys,
  collisionSummary,
  collisionWarning,
  sharingWorkspace,
} from './collisions.js';

export interface CollisionWatch {
  // One line for the chat's status bar.
  status(): string | undefined;
  // The last finished check. Undefined before it, and while sharing is off.
  latest(): Check | undefined;
  // Compares the latest files.
  refresh(): Promise<void>;
  // Ends a check in progress and forgets the last one, for when sharing is turned on or off.
  reset(): void;
  // A warning this worker has not had yet.
  next(): string | undefined;
  // Marks the last warning from next as delivered, so it is not repeated.
  sent(): void;
  stop(): void;
}

interface WatchOptions {
  cwd: string;
  label?: string | undefined;
  includeNew?: boolean | undefined;
  interval?: number | undefined;
  check?: (signal: AbortSignal) => Promise<Check | undefined>;
}

const defaultInterval = 60_000;
// Fetches by other watchers in this chat within this window are reused.
const sharedFetch = 15_000;
// A worker that keeps running into new collisions still gets to finish.
const warningLimit = 5;

// Compares one checkout with everyone's unfinished work while chat is open. Does nothing in a clone that is not
// sharing, and notices when sharing is turned on or off.
export function watchCollisions(options: WatchOptions): CollisionWatch {
  const controller = new AbortController();
  const { signal } = controller;
  const run =
    options.check ??
    (async (signal: AbortSignal) => {
      const work = await sharingWorkspace(options.cwd, signal);
      return (
        work &&
        checkCollisions(work, {
          label: options.label,
          includeNew: options.includeNew,
          maxFetchAge: sharedFetch,
          signal,
        })
      );
    });
  let round = new AbortController();
  let latest: Check | undefined;
  let running: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let offered: Collision[] = [];
  let told = new Set<string>();
  let warnings = 0;

  const check = async () => {
    const current = round;
    try {
      const result = await run(AbortSignal.any([signal, current.signal]));
      if (current !== round) return;
      latest = result;
      // A collision that was resolved is reported again if it comes back.
      const present = new Set(latest?.collisions.flatMap(collisionKeys));
      told = new Set([...told].filter((key) => present.has(key)));
    } catch {
      // Collision checks never interrupt the chat or a worker. The next one tries again.
    }
  };
  function start() {
    clearTimeout(timer);
    running ??= check().finally(() => {
      running = undefined;
      if (!signal.aborted) timer = setTimeout(start, options.interval ?? defaultInterval).unref();
    });
    return running;
  }
  void start();

  return {
    status: () => latest && collisionSummary(latest.collisions),
    latest: () => latest,
    async refresh() {
      if (signal.aborted || warnings >= warningLimit) return;
      // A check already running may have read the files before the last edit.
      await running;
      await start();
    },
    reset() {
      round.abort();
      round = new AbortController();
      latest = undefined;
    },
    next() {
      if (warnings >= warningLimit) return undefined;
      offered = (latest?.collisions ?? []).filter((collision) =>
        collisionKeys(collision).some((key) => !told.has(key)),
      );
      return offered.length ? collisionWarning(offered, latest!.base) : undefined;
    },
    sent() {
      if (offered.length) warnings++;
      for (const key of offered.flatMap(collisionKeys)) told.add(key);
      offered = [];
    },
    stop() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}
