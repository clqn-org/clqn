import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

// An absolute loader URL also works when a CLI test runs from a temporary working directory.
export const sourceNodeArgs = ['--conditions=clqn-source', '--import', import.meta.resolve('tsx')];

// An empty Git configuration. Git for Windows understands this path, but not the device path in os.devNull.
export const noGitConfig = '/dev/null';

// Windows has no Unix file modes. Private files there rely on the user profile's own access rules.
export const unixModes = process.platform !== 'win32';

export async function installedProgram(name: string): Promise<string> {
  const { stdout } = await execute(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  return stdout.split('\n')[0]!.trim();
}

// Windows runs programs by extension and ignores a script's first line, so a small launcher stands in for it.
const launcher = String.raw`using System; using System.Diagnostics; using System.IO;
class Launcher {
  static int Main() {
    string self = Process.GetCurrentProcess().MainModule.FileName;
    string line = Environment.CommandLine.TrimStart();
    int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
    string args = end <= 0 || end >= line.Length ? "" : line.Substring(end);
    ProcessStartInfo info = new ProcessStartInfo(File.ReadAllText(self + ".node"), "\"" + self + ".js\"" + args);
    info.UseShellExecute = false;
    using (Process child = Process.Start(info)) { child.WaitForExit(); return child.ExitCode; }
  }
}
`;

async function windowsLauncher(): Promise<string> {
  const built = join(tmpdir(), `clqn-launcher-${createHash('sha256').update(launcher).digest('hex').slice(0, 12)}.exe`);
  const ready = await access(built).then(
    () => true,
    () => false,
  );
  if (ready) return built;
  const draft = `${built}.${process.pid}`;
  await writeFile(`${draft}.cs`, launcher);
  // Part of Windows itself, so tests need nothing else installed.
  const compiler = join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await execute(compiler, ['/nologo', `/out:${draft}.exe`, `${draft}.cs`]);
  await rename(`${draft}.exe`, built);
  return built;
}

// Puts a program in a folder that runs the given Node script (CommonJS) with its arguments.
export async function fakeProgram(directory: string, name: string, script: string): Promise<void> {
  if (process.platform !== 'win32') {
    await writeFile(join(directory, name), `#!${process.execPath}\n${script}`, { mode: 0o755 });
    return;
  }
  const program = join(directory, `${name}.exe`);
  await copyFile(await windowsLauncher(), program);
  await writeFile(`${program}.node`, process.execPath);
  await writeFile(`${program}.js`, script);
}
