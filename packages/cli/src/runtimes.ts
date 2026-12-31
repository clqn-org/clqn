import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { delimiter, resolve } from 'node:path';

// The agent CLIs clqn works with. Kept free of other modules, because the plugins bundle it too.
export const runtimes = ['codex', 'claude'] as const;
export type Runtime = (typeof runtimes)[number];

export const runtimeNames: Record<Runtime, string> = { claude: 'Claude Code', codex: 'Codex' };

// On Windows, spawning `claude` without a shell also runs claude.com or claude.exe, and the native Claude Code
// installer adds only claude.exe to PATH.
const programNames = (runtime: Runtime, platform: NodeJS.Platform) =>
  platform === 'win32' ? [runtime, `${runtime}.com`, `${runtime}.exe`] : [runtime];

async function installed(runtime: Runtime, path: string, platform: NodeJS.Platform) {
  const directories = path.split(delimiter).filter(Boolean);
  return Promise.any(
    directories.flatMap((directory) =>
      programNames(runtime, platform).map(async (name) => {
        const file = resolve(directory, name);
        await access(file, constants.X_OK);
        if (!(await stat(file)).isFile()) throw new Error();
      }),
    ),
  ).then(
    () => true,
    () => false,
  );
}

// The agent CLIs on PATH, in the order the orchestrator prefers them.
export async function installedRuntimes(
  path = process.env.PATH ?? '',
  platform = process.platform,
): Promise<Runtime[]> {
  const found = await Promise.all(runtimes.map((runtime) => installed(runtime, path, platform)));
  return runtimes.filter((_, index) => found[index]);
}
