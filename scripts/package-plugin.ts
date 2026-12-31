// Generates the parts of plugins/clqn that come from the source: its program, hooks, versions, and licenses.
// The result is committed, because Claude Code and Codex install plugins straight from this repository.
// Run: npm run package:plugin
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { hookGroups } from '../packages/cli/src/agent-hooks.js';

const root = new URL('../', import.meta.url);
const plugin = new URL('plugins/clqn/', root);
const read = (path: string) => readFile(new URL(path, root), 'utf8');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export async function pluginFiles(): Promise<Map<string, string>> {
  const { version } = JSON.parse(await read('package.json')) as { version: string };
  const bundled = await build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: ['packages/cli/src/plugin.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    write: false,
    outfile: 'clqn.mjs',
    define: { 'process.env.CLQN_PLUGIN_VERSION': JSON.stringify(version) },
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  });
  const files = new Map([
    ['scripts/clqn.mjs', bundled.outputFiles[0]!.text],
    ['LICENSE.md', await read('LICENSE.md')],
    ['THIRD_PARTY_LICENSES.txt', `commander\n\n${await read('node_modules/commander/LICENSE')}`],
  ]);
  // Claude Code starts a program directly. Codex uses a shell that differs between systems, so its command has no
  // shell variables: Node reads where the plugin is from the environment.
  const claude = {
    type: 'command' as const,
    command: 'node',
    args: [`\${CLAUDE_PLUGIN_ROOT}/scripts/clqn.mjs`, 'hook', 'claude'],
  };
  const codex = {
    type: 'command' as const,
    command: `node -e "import(require('node:url').pathToFileURL(process.env.PLUGIN_ROOT + '/scripts/clqn.mjs'))" hook codex`,
  };
  const introduce = { args: [...claude.args, '--introduce'] };
  files.set(
    'hooks/hooks.json',
    json({
      hooks: {
        ...hookGroups('claude', claude),
        SessionStart: hookGroups('claude', { ...claude, ...introduce }).SessionStart,
      },
    }),
  );
  files.set(
    'hooks/codex.json',
    json({
      hooks: {
        ...hookGroups('codex', codex),
        SessionStart: hookGroups('codex', {
          ...codex,
          command: `${codex.command} --introduce`,
        }).SessionStart,
      },
    }),
  );
  for (const path of ['plugin.json', '.claude-plugin/plugin.json']) {
    const manifest = JSON.parse(await readFile(new URL(path, plugin), 'utf8')) as Record<string, unknown>;
    files.set(path, json({ ...manifest, version }));
  }
  return files;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = await pluginFiles();
  for (const [path, contents] of files) await writeFile(new URL(path, plugin), contents);
  console.log(`Wrote ${files.size} files to plugins/clqn`);
}
