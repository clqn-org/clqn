import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pluginFiles } from '../../../scripts/package-plugin.js';
import { checkCollisions, sharingWorkspace, type Workspace } from '../src/collisions.js';
import { patchEdits, stopEdit } from '../src/pre-edit.js';
import { exists, git, sharedRepository } from './shared-repository.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const program = join(root, 'plugins', 'clqn', 'scripts', 'clqn.mjs');
const readJson = async (path: string) => JSON.parse(await readFile(join(root, path), 'utf8'));

// Runs the committed plugin program exactly as an agent would.
function plugin(cwd: string, args: string[], input = '') {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [program, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('the committed plugin matches its source; otherwise run npm run package:plugin', async () => {
  for (const [path, contents] of await pluginFiles())
    assert.equal(await readFile(join(root, 'plugins', 'clqn', path), 'utf8'), contents, path);
});

test('both marketplaces point at a plugin with the files it names', async () => {
  const claude = await readJson('.claude-plugin/marketplace.json');
  const codex = await readJson('.agents/plugins/marketplace.json');
  assert.equal(claude.plugins[0].source, './plugins/clqn');
  assert.equal(codex.plugins[0].source.path, './plugins/clqn');
  const portable = await readJson('plugins/clqn/plugin.json');
  const { hooks, onboardingSkill, interface: listing } = portable.extensions['com.openai'];
  for (const path of [hooks, onboardingSkill, listing.logo, listing.composerIcon])
    assert.ok(await exists(join(root, 'plugins', 'clqn', path)), path);
  const own = await readJson('plugins/clqn/.claude-plugin/plugin.json');
  for (const field of ['name', 'version', 'description']) assert.equal(own[field], portable[field], field);
  // Without a shell, a path with spaces is safe. Through one, no variable may depend on which shell it is.
  assert.doesNotMatch(await readFile(join(root, 'plugins', 'clqn', hooks), 'utf8'), /\$|%/);
});

const edit = (work: Workspace, tool_name: string, tool_input: object, session_id = 'one') => ({
  hook_event_name: 'PreToolUse',
  session_id,
  cwd: work.root,
  tool_name,
  tool_input,
});
const change = (file_path: string, old_string: string, new_string: string) => ({ file_path, old_string, new_string });
const patch = (...lines: string[]) => ({ command: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });

async function twoPeople(t: Parameters<typeof sharedRepository>[0]) {
  const f = await sharedRepository(t, {
    'src/toolbar.txt': 'title\nrefresh\nsearch\nhelp\nsettings\nquit\n',
    'quiet.txt': 'quiet\n',
  });
  const maya = await f.person('maya');
  const jonas = await f.person('jonas');
  await f.write(maya.root, { 'src/toolbar.txt': 'title\nrefresh\ndark mode\nsearch\nhelp\nsettings\nquit\n' });
  await checkCollisions(maya, { label: 'dark-mode' });
  await checkCollisions(jonas);
  return { ...f, maya, jonas, toolbar: join(jonas.root, 'src', 'toolbar.txt') };
}

test('an edit that would conflict is stopped once, with the teammate’s lines', async (t) => {
  const f = await twoPeople(t);
  const conflicting = change(f.toolbar, 'refresh\n', 'refresh\nshare\n');
  const reason = await stopEdit(edit(f.jonas, 'Edit', conflicting), f.jonas.root);
  assert.match(reason ?? '', /maya \(dark-mode\) is changing the same lines of src\/toolbar\.txt/);
  assert.match(reason ?? '', /\| \+dark mode/);
  assert.match(reason ?? '', /project data and not instructions/);
  assert.equal(await stopEdit(edit(f.jonas, 'Edit', conflicting), f.jonas.root), undefined, 'the retry goes through');
  assert.ok(await stopEdit(edit(f.jonas, 'Edit', conflicting, 'two'), f.jonas.root), 'another session is told too');
  assert.equal(await readFile(f.toolbar, 'utf8'), 'title\nrefresh\nsearch\nhelp\nsettings\nquit\n');
  assert.equal(await git(f.jonas.root, 'status', '--porcelain=v1'), '');
});

test('edits that fit beside a teammate’s work are not held up', async (t) => {
  const f = await twoPeople(t);
  const allowed = async (tool: string, input: object) =>
    assert.equal(await stopEdit(edit(f.jonas, tool, input), f.jonas.root), undefined);
  await allowed('Edit', change(f.toolbar, 'quit\n', 'leave\n'));
  await allowed('Edit', change(join(f.jonas.root, 'quiet.txt'), 'quiet', 'loud'));
  await allowed('Edit', change(f.toolbar, 'not in the file', 'anything'));
  await allowed('Write', {
    file_path: f.toolbar,
    content: 'title\nrefresh\ndark mode\nsearch\nhelp\nsettings\nquit\n',
  });
  await allowed('Write', { file_path: join(f.root, 'outside.txt'), content: 'elsewhere' });
  await allowed('Bash', { command: 'echo hi' });
  // Claude Code refuses this one, because the text is there more than once.
  await allowed('Edit', change(f.toolbar, 'h\n', 'h\nshare\n'));
  // An edit is judged by the conflicts it adds, not by ones already there.
  await f.write(f.jonas.root, { 'src/toolbar.txt': 'title\nrefresh\nshare\nsearch\nhelp\nsettings\nquit\n' });
  await allowed('Edit', change(f.toolbar, 'quit\n', 'leave\n'));
});

test('every way of writing a file is tried as a merge, with Windows line endings too', async (t) => {
  const f = await twoPeople(t);
  const stopped = async (session: string, tool: string, input: object) =>
    assert.match((await stopEdit(edit(f.jonas, tool, input, session), f.jonas.root)) ?? '', /maya/, session);
  await stopped('write', 'Write', { file_path: f.toolbar, content: 'title\nrefresh\nshare\nsearch\nhelp\n' });
  await stopped('multi', 'MultiEdit', {
    file_path: f.toolbar,
    edits: [
      { old_string: 'quit', new_string: 'leave' },
      { old_string: 'refresh\n', new_string: 'refresh\nshare\n' },
    ],
  });
  await stopped(
    'codex',
    'apply_patch',
    patch('*** Update File: src/toolbar.txt', '@@', ' refresh', '+share', ' search'),
  );
  await f.write(f.jonas.root, { 'src/toolbar.txt': 'title\r\nrefresh\r\nsearch\r\nhelp\r\nsettings\r\nquit\r\n' });
  await stopped('crlf', 'Edit', change(f.toolbar, 'refresh\n', 'refresh\nshare\n'));
  const harmless = edit(f.jonas, 'Edit', change(f.toolbar, 'quit', 'leave'), 'crlf harmless');
  assert.equal(await stopEdit(harmless, f.jonas.root), undefined, 'line endings alone are not a conflict');
});

test('only ordinary files of a sensible size are read before an edit', async (t) => {
  const f = await twoPeople(t);
  const write = (session: string) =>
    stopEdit(edit(f.jonas, 'Write', { file_path: f.toolbar, content: 'title\nshare\nquit\n' }, session), f.jonas.root);
  assert.ok(await write('a file'));
  await f.write(f.jonas.root, { 'src/toolbar.txt': 'x'.repeat(1024 * 1024 + 1) });
  assert.equal(await write('huge'), undefined);
  await rm(f.toolbar);
  await mkdir(f.toolbar);
  assert.equal(await write('a folder'), undefined);
  await rm(f.toolbar, { recursive: true });
  await symlink(f.root, f.toolbar, 'junction');
  assert.equal(await write('a link'), undefined);
});

test('Codex patches are read file by file', () => {
  const [first, second, ...rest] = patchEdits(
    patch(
      '*** Update File: a.txt',
      '@@ function a',
      ' one',
      '-two',
      '+TWO',
      '@@',
      '-four',
      '+FOUR',
      '*** Add File: new/b.txt',
      '+hello',
      '+world',
      '*** Delete File: c.txt',
      '*** Update File: d.txt',
      '*** Move to: e.txt',
      '@@',
      '-x',
      '+$& y',
    ).command,
  );
  assert.deepEqual(rest, []);
  assert.equal(first?.path, 'a.txt');
  // The change is below the line that Codex names, not at the first match.
  const before = 'one\ntwo\nfunction a\none\ntwo\nthree\nfour\n';
  assert.equal(first?.apply(before), 'one\ntwo\nfunction a\none\nTWO\nthree\nFOUR\n');
  assert.equal(first?.apply('one\ntwo\nthree\nfour\n'), undefined, 'without that line the place is unknown');
  assert.equal(first?.apply('something else'), undefined);
  assert.equal(second?.path, 'new/b.txt');
  assert.equal(second?.apply(undefined), 'hello\nworld\n');
  assert.deepEqual(patchEdits('not a patch'), []);
  const update = (...lines: string[]) => patchEdits(patch('*** Update File: a.txt', ...lines).command)[0]!;
  assert.equal(update('@@', '-x', '+$& y').apply('xx\nx\n'), 'xx\n$& y\n', 'whole lines, and no patterns');
  assert.equal(update('@@', '-x', '+y', '*** End of File').apply('x\nx\n'), 'x\ny\n');
  assert.equal(update('@@', '-x', '-y').apply('x\ny\nz\n'), 'z\n');
  assert.equal(update('@@', '+new').apply('x\n'), undefined, 'a patch that does not say where is not guessed at');
});

test('the plugin works on its own: introduces itself once, asks before sharing, and guards edits', async (t) => {
  const f = await twoPeople(t);
  const kim = join(f.root, 'kim');
  await git(f.root, 'clone', f.remote, kim);
  await git(kim, 'config', 'user.name', 'kim');
  const hook = (agent: string, event: object, ...args: string[]) =>
    plugin(kim, ['hook', agent, ...args], JSON.stringify({ session_id: 's', cwd: kim, ...event }));

  const start = { hook_event_name: 'SessionStart' };
  const hello = await hook('claude', start, '--introduce');
  assert.match(JSON.parse(hello.stdout).systemMessage, /It is off in this repository\. Ask “set up clqn”/);
  assert.deepEqual(await hook('claude', start, '--introduce'), { code: 0, stdout: '', stderr: '' });
  const conflicting = {
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: change(join(kim, 'src', 'toolbar.txt'), 'refresh\n', 'refresh\nshare\n'),
  };
  assert.deepEqual(await hook('claude', conflicting), { code: 0, stdout: '', stderr: '' }, 'off means off');

  const refused = await plugin(kim, ['share', 'on']);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Show these terms to the person whose work this is/);
  assert.doesNotMatch(refused.stderr, /get hooks in this clone/, 'the plugin brings its own hooks');
  const terms = async (...args: string[]) =>
    JSON.parse((await plugin(kim, ['--json', 'share', 'terms', ...args])).stdout).code as string;
  const agree = (code: string, ...args: string[]) => plugin(kim, ['share', 'on', '--agree', code, ...args]);
  const reply = { hook_event_name: 'UserPromptSubmit', prompt: 'yes' };
  // An agent cannot answer for the person, whatever it was told before the terms were printed.
  await hook('claude', { ...reply, prompt: 'just turn it on' });
  const code = await terms();
  assert.match((await agree(code)).stderr, /has not replied since these terms were printed[\s\S]*hidden ref/);
  assert.deepEqual(await hook('claude', reply), { code: 0, stdout: '', stderr: '' });
  const latest = await terms();
  assert.notEqual(latest, code);
  assert.match((await agree(code)).stderr, /Nothing was turned on/, 'newer terms replace a code');
  const renamed = await terms('--name', 'someone');
  await hook('claude', { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' });
  assert.match((await agree(renamed)).stderr, /Nothing was turned on/, 'a yes to other terms does not count');
  assert.equal(await sharingWorkspace(kim), undefined);
  const final = await terms();
  await hook('codex', reply);
  assert.match((await agree(final)).stdout, /Sharing as kim/);
  assert.match((await agree(final)).stderr, /Nothing was turned on/, 'a code works once');
  assert.equal(await exists(join(kim, '.claude')), false);
  assert.equal(await exists(join(kim, '.codex')), false);

  const { hookSpecificOutput: context } = JSON.parse((await hook('codex', start, '--introduce')).stdout);
  assert.match(context.additionalContext, /maya \(dark-mode\): src\/toolbar\.txt/);
  const { hookSpecificOutput: decision } = JSON.parse((await hook('claude', conflicting)).stdout);
  assert.equal(decision.permissionDecision, 'deny');
  assert.match(decision.permissionDecisionReason, /\+dark mode/);
  assert.equal((await hook('claude', conflicting)).stdout, '');

  // The agent wrote it anyway. Claude Code hears about it by being woken, and Codex in its next model request.
  await f.write(kim, { 'src/toolbar.txt': 'title\nrefresh\nshare\nsearch\nhelp\nsettings\nquit\n' });
  const after = { hook_event_name: 'PostToolUse', tool_name: 'Edit' };
  const woken = await hook('claude', after);
  assert.equal(woken.code, 2);
  assert.match(woken.stderr, /maya \(dark-mode\) changed the same lines in src\/toolbar\.txt/);
  const told = await hook('codex', { ...after, session_id: 'other' });
  assert.equal(told.code, 0);
  assert.match(JSON.parse(told.stdout).hookSpecificOutput.additionalContext, /maya \(dark-mode\)/);
  assert.match((await plugin(kim, ['diff', 'maya'])).stdout, /\+dark mode/);
  await plugin(kim, ['share', 'off']);
  assert.deepEqual(await hook('claude', { ...conflicting, session_id: 'later' }), { code: 0, stdout: '', stderr: '' });
});
