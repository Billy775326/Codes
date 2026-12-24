import { basename, isAbsolute } from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import { nativeFrameBytes } from '../../codex/rpc.js';
import { AppError, record } from '../../shared/errors.js';
import { withPreviewFile } from '../file-preview-source.js';

const blockBytes = 256 * 1024;
const markerBytes = 4096;
const maxTurns = 2048;
const maxFiles = 8;
type Span = { start: number; end: number };
type Index = { version: string; spans: Map<string, Span>; before: number; end: number };

// Only offsets are cached. The native thread and open file are checked for every read.
const indexes = new Map<string, Index>();
const changed = () => new AppError('HISTORY_CHANGED', 'History changed. Reopen the turn.', 409);

function readError(error: unknown) {
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return new AppError('HISTORY_TIMEOUT', 'History loading timed out. Try again.', 504);
  if (record(error) && ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error.code))
    return new AppError('HISTORY_UNAVAILABLE', 'Turn details are unavailable.', 404);
  return error;
}

export function rolloutPath(path: unknown, id: string) {
  return typeof path === 'string' &&
    isAbsolute(path) &&
    basename(path).startsWith('rollout-') &&
    basename(path).endsWith('-' + id + '.jsonl')
    ? path
    : undefined;
}

async function readBytes(file: FileHandle, position: number, length: number, signal: AbortSignal) {
  const bytes = Buffer.allocUnsafe(length);
  let offset = 0;
  while (offset < length) {
    signal.throwIfAborted();
    const read = await file.read(bytes, offset, length - offset, position + offset);
    if (!read.bytesRead) throw changed();
    offset += read.bytesRead;
  }
  return bytes;
}

function parse(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
}

function marker(bytes: Buffer, start: number) {
  if (!bytes.subarray(start, start + 256).includes('"task_started"')) return;
  const end = bytes.subarray(start, start + markerBytes).indexOf(10);
  if (end < 0) return;
  const row = parse(bytes.subarray(start, start + end));
  if (
    record(row) &&
    row.type === 'event_msg' &&
    row.payload?.type === 'task_started' &&
    typeof row.payload.turn_id === 'string' &&
    row.payload.turn_id.length <= 200
  )
    return row.payload.turn_id as string;
}

// Scan from the live end in bounded blocks. The overlap completes a marker split between blocks.
// Publish only complete scans so cancellation cannot leave gaps for the next reader.
async function locate(
  file: FileHandle,
  size: number,
  version: string,
  id: string,
  turnId: string | undefined,
  signal: AbortSignal,
) {
  const previous = indexes.get(id);
  const cached = previous?.version === version ? previous : undefined;
  if (turnId && cached?.spans.has(turnId)) return cached.spans.get(turnId);
  if (!turnId && cached?.spans.size) return cached.spans.values().next().value;
  if (!turnId && cached && size - cached.before >= nativeFrameBytes) return;
  const spans = new Map(cached?.spans);
  let before = cached?.before ?? size;
  let end = cached?.end ?? size;
  while (before > 0) {
    const lo = Math.max(0, before - blockBytes);
    const bytes = await readBytes(file, lo, Math.min(size, before + markerBytes) - lo, signal);
    let pos = before - lo;
    while (pos > 0) {
      const newline = bytes.lastIndexOf(10, pos - 1);
      if (newline < 0) break;
      pos = newline;
      const key = marker(bytes, pos + 1);
      if (!key) continue;
      const start = lo + pos + 1;
      if (key === turnId && spans.size >= maxTurns) return { start, end };
      if (spans.size < maxTurns && !spans.has(key)) spans.set(key, { start, end });
      end = start;
    }
    before = lo;
    if (
      (turnId ? spans.has(turnId) : spans.size > 0) ||
      (!turnId && size - before >= nativeFrameBytes)
    )
      break;
  }
  if (spans.size < maxTurns && (indexes.get(id) === previous || !indexes.has(id))) {
    indexes.delete(id);
    if (indexes.size >= maxFiles) indexes.delete(indexes.keys().next().value!);
    indexes.set(id, { version, spans, before, end });
  }
  return turnId ? spans.get(turnId) : spans.values().next().value;
}

async function fileVersion(file: FileHandle) {
  const info = await file.stat({ bigint: true });
  return [info.dev, info.ino, info.size, info.mtimeNs].join(':');
}

// A large rollout can contain many small turns. Only a large individual range needs a summary.
export async function legacyView(
  path: string,
  id: string,
  signal: AbortSignal,
  position: 'latest' | 'historical' | { turnId: string },
): Promise<'full' | 'summary' | 'probe'> {
  try {
    return await withPreviewFile(path, async (file, size) => {
      if (size < nativeFrameBytes) return 'full';
      if (position === 'historical') return 'probe';
      const span = await locate(
        file,
        size,
        await fileVersion(file),
        id,
        position === 'latest' ? undefined : position.turnId,
        signal,
      );
      return !span || span.end - span.start >= nativeFrameBytes ? 'summary' : 'full';
    });
  } catch (error) {
    if (signal.aborted) throw readError(signal.reason);
    if (error instanceof AppError || (record(error) && typeof error.code === 'string'))
      return 'full';
    throw error;
  }
}

export async function readRolloutTurn<T>(
  path: string,
  id: string,
  turnId: string,
  signal: AbortSignal,
  read: (file: FileHandle, span: Span, version: string) => Promise<T>,
) {
  signal.throwIfAborted();
  return withPreviewFile(path, async (file, size) => {
    const header = await readBytes(file, 0, Math.min(size, blockBytes), signal);
    const first = header.indexOf(10);
    const row = first >= 0 ? parse(header.subarray(0, first)) : undefined;
    if (!record(row) || row.type !== 'session_meta' || row.payload?.id !== id) throw changed();
    const version = await fileVersion(file);
    const span = await locate(file, size, version, id, turnId, signal);
    if (!span) throw new AppError('HISTORY_UNAVAILABLE', 'Turn details are unavailable.', 404);
    const result = await read(file, span, version);
    if ((await fileVersion(file)) !== version) throw changed();
    return result;
  }).catch((error: unknown) => {
    throw readError(error);
  });
}
