import type { FileHandle } from 'node:fs/promises';
import type { HistoryDetail, TurnDetails } from '../../shared/types.js';
import { AppError, record } from '../../shared/errors.js';
import { readRolloutTurn } from './rollout.js';

const maxLine = 256 * 1024;
const maxText = 32 * 1024;
const maxPage = 512 * 1024 - 256; // Reserve space for the envelope and next cursor.
const maxEntries = 48;
const tailBytes = 8192;

function project(line: Buffer, tail?: Buffer): HistoryDetail | undefined {
  // Project only visible events. Never expose raw instructions, reasoning, or tool payloads.
  const prefix = line.subarray(0, 256).toString();
  if (!/"type"\s*:\s*"event_msg"/.test(prefix)) return;
  if (tail) {
    if (!prefix.includes('"image_generation_end"'))
      return /"(user_message|agent_message|exec_command_end)"/.test(prefix)
        ? { kind: 'omitted' }
        : undefined;
    // Native generated images have a large inline result followed by the saved path.
    // Retain the JSON envelope without buffering or decoding the base64 bytes.
    const begin = line.indexOf('"result":"');
    const end = tail.indexOf(34);
    if (begin < 0 || end < 0) return { kind: 'image' };
    line = Buffer.concat([line.subarray(0, begin + 10), tail.subarray(end)]);
  }
  let value;
  try {
    value = JSON.parse(line.toString('utf8'));
  } catch {
    return { kind: 'omitted' };
  }
  if (!record(value) || value.type !== 'event_msg' || !record(value.payload)) return;
  const p = value.payload;
  const text = (kind: 'user' | 'assistant' | 'command', content: string): HistoryDetail => ({
    kind,
    text: content.slice(0, maxText),
    ...(content.length > maxText ? { truncated: true } : {}),
  });
  switch (p.type) {
    case 'user_message':
    case 'agent_message':
      if (typeof p.message === 'string')
        return text(p.type === 'user_message' ? 'user' : 'assistant', p.message);
      return { kind: 'omitted' };
    case 'exec_command_end': {
      const command = Array.isArray(p.command)
        ? p.command.filter((s: unknown) => typeof s === 'string').join(' ')
        : '';
      const output = typeof p.aggregated_output === 'string' ? p.aggregated_output : '';
      return text('command', [command, output].filter(Boolean).join('\n\n'));
    }
    case 'image_generation_end':
      return typeof p.saved_path === 'string' &&
        p.saved_path.startsWith('/') &&
        p.saved_path.length <= 4096 &&
        !/[\x00-\x1f\\]/.test(p.saved_path)
        ? { kind: 'image', path: p.saved_path }
        : { kind: 'image' };
  }
}

// Limit retained bytes even if a line is larger than the entire normal RPC budget.
async function* entries(file: FileHandle, start: number, end: number, signal: AbortSignal) {
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const head = Buffer.allocUnsafe(maxLine);
  let length = 0;
  let tail: Buffer | undefined;
  let position = start;
  while (position < end) {
    const { bytesRead } = await file.read(
      buffer,
      0,
      Math.min(buffer.length, end - position),
      position,
    );
    if (!bytesRead) throw new AppError('HISTORY_CHANGED', 'History changed. Reopen the turn.', 409);
    const chunk = buffer.subarray(0, bytesRead);
    signal.throwIfAborted();
    let from = 0;
    while (from < chunk.length) {
      const newline = chunk.indexOf(10, from);
      const to = newline < 0 ? chunk.length : newline;
      const part = chunk.subarray(from, to);
      if (length < maxLine) part.copy(head, length);
      if (length + part.length > maxLine) {
        const previous = tail ?? head.subarray(Math.max(0, length - tailBytes), length);
        tail =
          part.length >= tailBytes
            ? Buffer.from(part.subarray(-tailBytes))
            : Buffer.concat([previous, part]).subarray(-tailBytes);
      }
      length += part.length;
      position += part.length;
      if (newline < 0) break;
      const entry = project(head.subarray(0, length), tail);
      if (entry) yield { entry, position: position - length };
      position++;
      length = 0;
      tail = undefined;
      from = newline + 1;
    }
  }
  if (length) yield { entry: { kind: 'omitted' } as const, position: position - length };
}

export async function turnDetails(
  path: string,
  id: string,
  turnId: string,
  page: string | undefined,
  signal: AbortSignal,
): Promise<TurnDetails> {
  return readRolloutTurn(path, id, turnId, signal, async (file, span, version) => {
    let start = span.start;
    if (page) {
      const [offset, revision] = page.split('@');
      start = Number(offset);
      if (
        version !== revision ||
        !Number.isSafeInteger(start) ||
        start < span.start ||
        start >= span.end ||
        (await file.read(Buffer.alloc(1), 0, 1, start - 1)).buffer[0] !== 10
      )
        throw new AppError('HISTORY_CHANGED', 'History changed. Reopen the turn.', 409);
    }
    const result: HistoryDetail[] = [];
    let bytes = 0;
    for await (const { entry, position } of entries(file, start, span.end, signal)) {
      bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (result.length >= maxEntries || bytes > maxPage)
        return { entries: result, next: position + '@' + version };
      result.push(entry);
    }
    return { entries: result, next: null };
  });
}
