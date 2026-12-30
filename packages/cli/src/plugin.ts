#!/usr/bin/env node
import { Command } from 'commander';
import { addCollisionCommands } from './collision-commands.js';
import { terminalText } from './terminal.js';

// The part of clqn that Claude Code and Codex plugins carry: collisions through Git, without an account, a server,
// or anything to install. The terminal app has the same commands and shares its settings with this.
const program = new Command()
  .name('clqn')
  .description('Catch collisions with teammates before anyone commits')
  .version(process.env.CLQN_PLUGIN_VERSION ?? 'development')
  .option('--json', 'output machine-readable JSON');

addCollisionCommands(
  program,
  (value, human) =>
    console.log(program.opts().json ? JSON.stringify(value) : terminalText(human, process.stdout.isTTY)),
  true,
);

try {
  await program.parseAsync();
} catch (error) {
  const message = error instanceof Error ? error.message : 'Command failed';
  console.error(
    program.opts().json
      ? JSON.stringify({ error: { code: 'COMMAND_FAILED', message } })
      : terminalText(`Error: ${message}`, process.stderr.isTTY),
  );
  process.exitCode = 1;
}
