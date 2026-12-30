import { createHash, randomBytes } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gitResult } from './git.js';

// A coding agent turns sharing on for a person with a code. The code exists only once the terms were printed, and
// counts only after the person has replied since. It works once, for an hour, and for exactly those terms.
interface Agreement {
  code: string;
  terms: string;
  at: number;
  replied?: boolean;
}

const lifetime = 60 * 60 * 1000;
const agreementPath = (commonDir: string) => join(commonDir, 'clqn-agreement.json');
const digest = (terms: string) => createHash('sha256').update(terms).digest('hex');
const read = (commonDir: string) =>
  readFile(agreementPath(commonDir), 'utf8').then(
    (text) => JSON.parse(text) as Agreement,
    () => undefined,
  );
const write = (commonDir: string, agreement: Agreement) =>
  writeFile(agreementPath(commonDir), JSON.stringify(agreement), { mode: 0o600 });

// The code to print below the terms. It replaces an earlier one.
export async function newAgreement(commonDir: string, terms: string): Promise<string> {
  const code = randomBytes(4).toString('hex');
  await write(commonDir, { code, terms: digest(terms), at: Date.now() });
  return code;
}

// Called by the hooks that see a person's own messages and answers.
export async function personReplied(cwd: string): Promise<void> {
  const { stdout } = await gitResult(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], undefined, {
    allow: [128],
  });
  const commonDir = stdout.trim();
  const saved = commonDir && (await read(commonDir));
  if (saved && !saved.replied) await write(commonDir, { ...saved, replied: true });
}

export async function checkAgreement(
  commonDir: string,
  terms: string,
  code: string,
): Promise<'agreed' | 'no reply' | 'invalid'> {
  const valid = (saved: Agreement | undefined) =>
    saved?.code === code && saved.terms === digest(terms) && Date.now() - saved.at < lifetime;
  let saved = await read(commonDir);
  // The hook that notices a reply runs beside the agent, so it can be a moment behind.
  for (let tries = 0; valid(saved) && !saved!.replied && tries < 20; tries++) {
    await delay(100);
    saved = await read(commonDir);
  }
  if (!valid(saved)) return 'invalid';
  if (!saved!.replied) return 'no reply';
  await rm(agreementPath(commonDir), { force: true });
  return 'agreed';
}
