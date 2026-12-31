import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, relative, sep } from 'node:path';
import { git, gitFields, inside } from './git.js';
import { plain } from './text.js';

const timeout = 5 * 60 * 1000;
const outputLimit = 256 * 1024;
const remembered = 100;
// Files that choose what a build runs or installs. Someone else's changes to these need a person to look first, and
// their dependencies would not match the ones installed here either way. Case is ignored the way macOS and Windows ignore
// it, because .NPMRC is read as .npmrc there.
const buildInputs =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|\.yarnrc(\.yml)?|\.pnp\.c?js|\.pnp\.loader\.mjs|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.pnpmfile\.[cm]?js|bun\.lockb?|bunfig\.toml|\.npmrc|Cargo\.toml|Cargo\.lock|build\.rs|rust-toolchain(\.toml)?|go\.mod|go\.sum|go\.work|(GNU)?[Mm]akefile|pyproject\.toml|setup\.py|node_modules)$|(^|\/)(node_modules|\.cargo|\.yarn)\//iu;
// Only what finding and running build tools takes. Anything else could hold a credential.
const buildVariable =
  /^(PATH|PATHEXT|HOME|USER|USERNAME|LOGNAME|SHELL|LANG|LC_\w+|TZ|TEMP|TMP|TMPDIR|OS|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|ALLUSERSPROFILE|PROGRAMFILES.*|COMMONPROGRAMFILES.*|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|NUMBER_OF_PROCESSORS|PROCESSOR_\w+|XDG_\w+_HOME|JAVA_HOME|ANDROID_HOME|GOPATH|GOROOT|CARGO_HOME|RUSTUP_HOME|RUSTUP_TOOLCHAIN|PNPM_HOME|COREPACK_HOME|VOLTA_HOME|NVM_\w+|FNM_\w+)$/i;

export const isBuildInput = (file: string) => buildInputs.test(file);

export interface BuildTarget {
  root: string;
  commonDir: string;
  command: string;
  // A file that exists for as long as this build is allowed to run.
  consent?: string | undefined;
}
interface Trees {
  mine: string;
  theirs: string;
  combined: string;
  // Set when neither side is this member's own work.
  myName?: string | undefined;
  theirName: string;
}
export interface BuildResult {
  ok: boolean;
  output: string;
  timedOut?: boolean;
}

// Suggests the project's own type check or compile step.
export async function detectBuild(root: string): Promise<string | undefined> {
  const has = (file: string) =>
    access(join(root, file)).then(
      () => true,
      () => false,
    );
  try {
    const { scripts } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const script = ['typecheck', 'type-check', 'check-types', 'tsc'].find((name) => scripts?.[name]);
    if (script) {
      if (await has('pnpm-lock.yaml')) return `pnpm run ${script}`;
      return (await has('yarn.lock')) ? `yarn run ${script}` : `npm run ${script}`;
    }
  } catch {
    // No package.json, or one npm could not read either.
  }
  if (await has('tsconfig.json')) return 'tsc --noEmit';
  if (await has('Cargo.toml')) return 'cargo check --quiet';
  if (await has('go.mod')) return 'go vet ./...';
  return undefined;
}

// Reports output only when the merged work fails and each side passes on its own.
export async function breaksTogether(
  target: BuildTarget,
  trees: Trees,
  signal?: AbortSignal,
): Promise<{ output?: string; skipped?: string } | undefined> {
  const { mine, theirs, combined, myName, theirName } = trees;
  if (combined === mine || combined === theirs) return undefined;
  const together = await buildTree(target, combined, signal);
  if (together.ok) return undefined;
  if (together.timedOut) return { skipped: 'The combined build took too long' };
  if (!(await buildTree(target, mine, signal)).ok)
    return {
      skipped: `${myName ? `${myName} does` : 'Your work does'} not build on its own yet, so combined builds were not compared`,
    };
  if (!(await buildTree(target, theirs, signal)).ok)
    return { skipped: `${theirName}'s work does not build on its own yet` };
  return { output: together.output };
}

const allowed = ({ consent }: BuildTarget) =>
  !consent ||
  access(consent).then(
    () => true,
    () => false,
  );

let queue: Promise<unknown> = Promise.resolve();

// Builds one tree in a clean copy. Results are remembered by tree, and builds run one at a time.
export function buildTree(target: BuildTarget, tree: string, signal?: AbortSignal): Promise<BuildResult> {
  const result = queue.then(async () => {
    signal?.throwIfAborted();
    const cachePath = join(target.commonDir, 'clqn', 'builds.json');
    const installed = await stat(join(await installedRoot(target), 'node_modules')).catch(() => undefined);
    const key = createHash('sha256')
      .update(JSON.stringify([target.command, tree, installed?.mtimeMs]))
      .digest('hex');
    const read = async () =>
      JSON.parse(await readFile(cachePath, 'utf8').catch(() => '{}')) as Record<string, BuildResult>;
    const known = (await read().catch(() => ({}) as Record<string, BuildResult>))[key];
    if (known) return known;
    if (!(await allowed(target))) throw new Error('Sharing was turned off');
    const built = await buildCopy(target, tree, signal);
    // A slow build is remembered too, or it would run again on every check.
    const all = Object.entries(await read().catch(() => ({}))).slice(1 - remembered);
    await writeFile(cachePath, JSON.stringify(Object.fromEntries([...all, [key, built]])));
    return built;
  });
  queue = result.catch(() => undefined);
  return result;
}

// Linked worktrees, such as those clqn opens for tasks, usually rely on the main checkout's packages.
async function installedRoot({ root, commonDir }: BuildTarget) {
  const own = await stat(join(root, 'node_modules')).catch(() => undefined);
  return own ? root : dirname(commonDir);
}

// Copies left behind when clqn was closed in the middle of a build.
async function removeLeftovers(parent: string) {
  for (const name of await readdir(parent).catch(() => [] as string[])) {
    const path = join(parent, name);
    const found = name.startsWith('build-') ? await lstat(path).catch(() => undefined) : undefined;
    if (found && Date.now() - found.mtimeMs > 3 * timeout)
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function buildCopy(target: BuildTarget, tree: string, signal?: AbortSignal): Promise<BuildResult> {
  const { root, commonDir } = target;
  const installed = await realpath(await installedRoot(target));
  // Inside .git, so Node also finds the packages installed in the project by looking up the folder tree.
  const directory = join(commonDir, 'clqn', `build-${randomUUID().slice(0, 8)}`);
  const index = `${directory}.index`;
  const env = { GIT_INDEX_FILE: index, GIT_LFS_SKIP_SMUDGE: '1' };
  await removeLeftovers(join(commonDir, 'clqn'));
  await mkdir(directory, { recursive: true });
  try {
    await git(root, ['read-tree', tree], signal, { env });
    await git(root, ['checkout-index', '--all', '--force', `--prefix=${directory.split(sep).join('/')}/`], signal, {
      env,
    });
    const manifests = await gitFields(root, ['ls-files', '-z', '--', 'package.json', '**/package.json'], signal, {
      env,
    });
    const packages = manifests.map((file) => dirname(file));
    // Packages in this repository must resolve to the copy, not to the live checkout they are linked to.
    for (const path of new Set(['.', ...packages])) await linkModules(installed, directory, path);
    return await run(target, directory, installed, signal);
  } finally {
    // Removes links without following them.
    await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
    await rm(index, { force: true });
  }
}

async function linkModules(root: string, copy: string, path: string) {
  const from = join(root, path, 'node_modules');
  const to = join(copy, path, 'node_modules');
  if (await lstat(to).catch(() => undefined)) return;
  const names = await readdir(from).catch(() => [] as string[]);
  const entries = (
    await Promise.all(
      names.map(async (name) =>
        name.startsWith('@') ? (await readdir(join(from, name))).map((child) => join(name, child)) : [name],
      ),
    )
  ).flat();
  for (const entry of entries) {
    const source = join(from, entry);
    const real = await realpath(source).catch(() => undefined);
    if (!real) continue;
    const inner = relative(root, real);
    const workspacePackage = inside(real, root) && !inner.split(sep).includes('node_modules');
    // Everything else at the top level is found by looking up from the copy.
    if (path === '.' && !workspacePackage) continue;
    const link = join(to, entry);
    await mkdir(dirname(link), { recursive: true });
    await symlink(workspacePackage ? join(copy, inner) : real, link, 'junction').catch(() => undefined);
  }
}

function run(target: BuildTarget, directory: string, installed: string, signal?: AbortSignal): Promise<BuildResult> {
  const { command, commonDir } = target;
  // The build runs teammates' code, so it gets no credentials from the environment.
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => buildVariable.test(name)),
  );
  const pathName = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  env[pathName] = [join(installed, 'node_modules', '.bin'), env[pathName]].filter(Boolean).join(delimiter);
  Object.assign(env, { CI: '1', NO_COLOR: '1', CARGO_TARGET_DIR: join(commonDir, 'clqn', 'cargo') });
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: directory,
      env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      // Its own process group, so stopping it also stops what it started.
      detached: process.platform !== 'win32',
    });
    let output = '';
    let timedOut = false;
    let revoked = false;
    const collect = (chunk: Buffer) => {
      if (output.length < outputLimit) output += chunk.toString();
    };
    const stop = () => {
      if (child.pid === undefined) return;
      if (process.platform === 'win32')
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
          'error',
          () => child.kill(),
        );
      else
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeout);
    const watch = setInterval(async () => {
      if (revoked || (await allowed(target))) return;
      revoked = true;
      stop();
    }, 500);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const done = () => {
      clearTimeout(timer);
      clearInterval(watch);
      signal?.removeEventListener('abort', stop);
    };
    child.once('error', (error) => {
      done();
      reject(error);
    });
    child.once('close', (code) => {
      done();
      if (signal?.aborted) reject(signal.reason);
      else if (revoked) reject(new Error('Sharing was turned off'));
      else
        resolve({
          ok: code === 0,
          output: code === 0 ? '' : diagnose(output, directory),
          ...(timedOut ? { timedOut } : {}),
        });
    });
  });
}

// The lines most likely to explain the failure, without the temporary folder's path.
function diagnose(output: string, directory: string): string {
  const cleaned = output
    .replaceAll(`${directory}${sep}`, '')
    .replaceAll(`${directory.split(sep).join('/')}/`, '')
    .split(/\r?\n/)
    .map((line) => plain(line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')).trimEnd())
    .filter((line) => line.trim() && !/^npm (error|ERR!)/i.test(line));
  // Node prints the source line that threw above the message itself.
  const errors = cleaned.filter(
    (line) => /\berror\b|\bcannot\b|\bundefined:/i.test(line) && !/\bnew \w*Error\(/.test(line),
  );
  return (errors.length ? errors.slice(0, 6) : cleaned.slice(-6)).map((line) => line.slice(0, 300)).join('\n');
}
