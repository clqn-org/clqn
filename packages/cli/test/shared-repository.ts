import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import { turnSharingOn, type Workspace, workspace } from '../src/collisions.js';

const execute = promisify(execFile);
export const git = async (cwd: string, ...args: string[]) =>
  (await execute('git', args, { cwd, encoding: 'utf8' })).stdout.trim();
export const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

// People with their own clones of one repository. The remote is a folder, so no test uses the network.
export async function sharedRepository(t: TestContext, files: Record<string, string> = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'clqn-collisions-')));
  const saved = { ...process.env };
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const config = join(root, 'gitconfig');
  await writeFile(config, '[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n');
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.CLQN_CONFIG_DIR = join(root, 'config');
  delete process.env.CLQN_AGENT_PROFILE;

  const write = async (directory: string, changes: Record<string, string>) => {
    for (const [name, text] of Object.entries(changes)) {
      await mkdir(dirname(join(directory, name)), { recursive: true });
      await writeFile(join(directory, name), text);
    }
  };
  const identify = async (directory: string, name: string) => {
    await git(directory, 'config', 'user.name', name);
    await git(directory, 'config', 'user.email', `${name}@example.com`);
  };
  const remote = join(root, 'remote.git');
  await git(root, 'init', '--bare', remote);
  const seed = join(root, 'seed');
  await git(root, 'clone', remote, seed);
  await identify(seed, 'seed');
  await write(seed, { 'shared.txt': 'one\ntwo\nthree\n', '.gitignore': 'secret.env\nnode_modules/\n', ...files });
  await git(seed, 'add', '.');
  await git(seed, 'commit', '-m', 'base');
  await git(seed, 'push', 'origin', 'HEAD:main');
  const person = async (name: string, build?: string): Promise<Workspace> => {
    const directory = join(root, name);
    await git(root, 'clone', remote, directory);
    await identify(directory, name);
    return turnSharingOn(await workspace(directory), name, build);
  };
  const shared = () => git(remote, 'for-each-ref', '--format=%(refname)', 'refs/clqn/wip');
  return { root, remote, seed, person, write, shared };
}
