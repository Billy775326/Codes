import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { turnDetails } from '../src/server/conversations/turn-details';
import { rolloutPath } from '../src/server/conversations/rollout';
let directory: string;
let path: string;
const signal = new AbortController().signal;
const row = (type: string, payload: object) => JSON.stringify({ type, payload }) + '\n';
const event = (type: string, fields: object) => row('event_msg', { type, ...fields });
const start = (turn_id: string) => event('task_started', { turn_id });
const message = (message: string) => event('agent_message', { message });
const read = (page?: string) => turnDetails(path, 'thread', 'turn', page, signal);
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'codes-turn-detail-'));
  path = join(directory, 'rollout-fixture-thread.jsonl');
  await writeFile(
    path,
    row('session_meta', { id: 'thread', base_instructions: 'not for display' }),
  );
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('separates log records across chunk boundaries, pages without overlaps, and refuses stale offsets', async () => {
  const messages = Array.from({ length: 103 }, (_, i) => message('Entry ' + i));
  const other = start('later') + message('later');
  // Split the target marker between two reverse scan blocks.
  const size = 256 * 1024;
  const padding = row('response_item', { type: 'reasoning', text: '' });
  const pad = size - Buffer.byteLength(start('turn') + messages.join('') + padding + other) + 12;
  await appendFile(
    path,
    start('before') +
      message('before') +
      start('turn') +
      row('response_item', { type: 'reasoning', text: 'x'.repeat(pad) }) +
      messages.join('') +
      other,
  );
  const first = await read();
  expect(first.entries).toHaveLength(48);
  const second = await read(first.next!);
  const third = await read(second.next!);
  expect(third.next).toBeNull();
  expect([...first.entries, ...second.entries, ...third.entries]).toEqual(
    messages.map((_, i) => ({ kind: 'assistant', text: 'Entry ' + i })),
  );
  await expect(read('0@' + first.next!.split('@')[1])).rejects.toMatchObject({
    code: 'HISTORY_CHANGED',
  });
  await appendFile(path, message('changed'));
  await expect(read(first.next!)).rejects.toMatchObject({ code: 'HISTORY_CHANGED' });
});

it('keeps oversized data, hidden events and unrelated sessions outside the response', async () => {
  await appendFile(
    path,
    start('turn') +
      row('response_item', { type: 'message', role: 'developer', content: 'sensitive' }) +
      event('agent_reasoning', { text: 'private' }) +
      event('image_generation_end', {
        result: 'x'.repeat(800000),
        saved_path: '/tmp/generated.png',
      }) +
      message('x'.repeat(400000)) +
      event('exec_command_end', { command: ['test'], aggregated_output: 'done' }) +
      message('end'),
  );
  expect((await read()).entries).toEqual([
    { kind: 'image', path: '/tmp/generated.png' },
    { kind: 'omitted' },
    { kind: 'command', text: 'test\n\ndone' },
    { kind: 'assistant', text: 'end' },
  ]);
  expect(rolloutPath(path, 'other')).toBeUndefined();
  expect(rolloutPath('relative', 'thread')).toBeUndefined();
  await expect(turnDetails(path, 'other', 'turn', undefined, signal)).rejects.toMatchObject({
    code: 'HISTORY_CHANGED',
  });
  await expect(turnDetails(path, 'thread', 'missing', undefined, signal)).rejects.toMatchObject({
    code: 'HISTORY_UNAVAILABLE',
  });
  await expect(
    turnDetails(path, 'thread', 'turn', undefined, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('reports missing local history without exposing filesystem errors', async () => {
  await rm(path);
  await expect(read()).rejects.toMatchObject({ code: 'HISTORY_UNAVAILABLE', status: 404 });
});

it('bounds formatted detail bytes before reaching the entry count', async () => {
  await appendFile(path, start('turn') + message('大'.repeat(35000)).repeat(12));
  const first = await read();
  expect(JSON.stringify(first).length).toBeLessThan(512 * 1024);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(512 * 1024);
  expect(first.entries[0]).toMatchObject({ truncated: true });
  expect(first.next).toBeTruthy();
});
