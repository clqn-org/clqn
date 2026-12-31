import assert from 'node:assert/strict';
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chatAttachmentLimit } from '@clqn/shared';
import { agentCommand, agentOutput } from '../src/agent-session.js';
import { clipboardImage, droppedPaths, filesExist, readAttachment } from '../src/attachments.js';

test('dropped files paste as paths, quoted or escaped, and other text stays text', () => {
  const dropped = (text: string) => droppedPaths(text, 'linux');
  assert.deepEqual(dropped('/Users/me/My\\ Shot.png '), ['/Users/me/My Shot.png']);
  assert.deepEqual(dropped('\'/tmp/a b.PDF\' "/tmp/c.jpg"'), ['/tmp/a b.PDF', '/tmp/c.jpg']);
  assert.deepEqual(dropped('file:///tmp/a%20b.webp'), ['/tmp/a b.webp']);
  const screenshot = '/var/folders/T/TemporaryItems/NSIRD_screencaptureui_A/Screenshot\\ at\\ 3.14.15\u202fPM.png';
  assert.deepEqual(dropped(screenshot), [
    '/var/folders/T/TemporaryItems/NSIRD_screencaptureui_A/Screenshot at 3.14.15\u202fPM.png',
  ]);
  assert.deepEqual(dropped('~/shot.gif'), [`${homedir()}/shot.gif`]);
  assert.deepEqual(droppedPaths('"C:\\Users\\me\\shot.png"', 'win32'), ['C:\\Users\\me\\shot.png']);
  for (const text of ['fix /tmp/a.png', '/tmp/notes.txt', 'shot.png', "'/tmp/a.png", '', '   '])
    assert.equal(dropped(text), undefined, text);
});

test('attachments read images and PDFs up to the size limit', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'clqn-attach-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const pdf = join(directory, 'spec.pdf');
  await writeFile(pdf, 'pdf');
  assert.deepEqual(await readAttachment(pdf), {
    name: 'spec.pdf',
    type: 'application/pdf',
    data: Buffer.from('pdf').toString('base64'),
  });
  await assert.rejects(readAttachment(join(directory, 'gone.png')), /gone\.png was not found/);
  // A pasted path to a file that isn't here stays text.
  assert.equal(await filesExist([pdf]), true);
  assert.equal(await filesExist([pdf, join(directory, 'gone.png')]), false);
  const empty = join(directory, 'empty.png');
  await writeFile(empty, '');
  await assert.rejects(readAttachment(empty), /empty/);
  const large = join(directory, 'large.png');
  await writeFile(large, '');
  await truncate(large, chatAttachmentLimit.bytes + 1);
  await assert.rejects(readAttachment(large), /over 5 MB/);
  assert.equal(await clipboardImage('win32'), undefined);
});

test('planning turns with images pass them to Codex as files and to Claude Code as a JSON message', () => {
  const codex = agentCommand('codex', '/profile.json', {
    project: '/t',
    role: 'orchestrator',
    images: ['/i/a.png'],
  }).args;
  assert.deepEqual(codex.slice(-2), ['--image=/i/a.png', '-']);
  const claude = agentCommand('claude', '/profile.json', { project: '/t', role: 'orchestrator', jsonInput: true }).args;
  assert.equal(claude[claude.indexOf('--input-format') + 1], 'stream-json');
  assert.equal(claude[claude.indexOf('--output-format') + 1], 'stream-json');
  const stream = [
    '{"type":"system","subtype":"init"}',
    '{"type":"assistant","message":{"usage":{"input_tokens":99}}}',
    '{"type":"result","result":"{\\"action\\":\\"reply\\"}","usage":{"input_tokens":10,"output_tokens":5}}',
  ].join('\n');
  assert.deepEqual(agentOutput('claude', stream), { tokens: 15, text: '{"action":"reply"}' });
});

test('a Claude Code worker may read the attachment folder', () => {
  const attachments = '/config/attachments/task';
  const claude = agentCommand('claude', '/profile.json', { project: '/work', role: 'worker', attachments }).args;
  assert.equal(claude[claude.lastIndexOf('--add-dir') + 1], attachments);
  const plain = agentCommand('claude', '/profile.json', { project: '/work', role: 'worker' }).args;
  assert.ok(!plain.includes(attachments));
});
