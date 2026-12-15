import { createRequire } from 'node:module';
import type { FileHandle } from 'node:fs/promises';
import type { FileSample } from '../shared/document-previews.js';

const require = createRequire(import.meta.url);
const sampleLimit = 16 * 1024;
const directoryBudget = 2 * 1024 * 1024;
const entryLimit = 200;

interface ZipDirectory {
  entryCount: number;
  readEntry(): void;
  close(): void;
  once(event: 'end', listener: () => void): void;
  once(event: 'error', listener: (error: Error) => void): void;
  on(event: 'entry', listener: (entry: { fileName: string }) => void): void;
}
const yauzl = require('yauzl') as {
  RandomAccessReader: new () => {
    read: (
      buffer: Buffer,
      offset: number,
      length: number,
      position: number,
      done: (error: unknown, count?: number) => void,
    ) => void;
  };
  fromRandomAccessReader(
    reader: object,
    size: number,
    options: { lazyEntries: true; autoClose: false },
    callback: (error: Error | null, zip: ZipDirectory) => void,
  ): void;
};

// Read names from the central directory only. Never inflate or extract untrusted entries.
function archiveDirectory(file: FileHandle, size: number, signal: AbortSignal) {
  // The outer file owner closes the descriptor. Only read the ranges requested by the ZIP parser.
  const reader = new yauzl.RandomAccessReader();
  let remaining = directoryBudget;
  reader.read = (buffer, offset, length, position, done) => {
    remaining -= length;
    if (
      signal.aborted ||
      remaining < 0 ||
      !Number.isSafeInteger(position) ||
      position < 0 ||
      position + length > size
    ) {
      done(new Error('Invalid or interrupted archive read'));
      return;
    }
    void file
      .read(buffer, offset, length, position)
      .then(({ bytesRead }) => done(null, bytesRead), done);
  };
  return new Promise<FileSample | undefined>((resolve) => {
    yauzl.fromRandomAccessReader(
      reader,
      size,
      { lazyEntries: true, autoClose: false },
      (error, zip) => {
        if (error) return resolve(undefined);
        const entries: string[] = [];
        const finish = () => {
          zip.close();
          resolve({ kind: 'archive', size, total: zip.entryCount, entries });
        };
        zip.once('error', () => {
          zip.close();
          resolve(undefined);
        });
        zip.once('end', finish);
        zip.on('entry', ({ fileName }) => {
          entries.push(fileName.length > 512 ? fileName.slice(0, 511) + '…' : fileName);
          if (entries.length === entryLimit) finish();
          else zip.readEntry();
        });
        zip.readEntry();
      },
    );
  });
}

export async function sampleFile(
  file: FileHandle,
  size: number,
  signal: AbortSignal,
): Promise<FileSample> {
  const head = Buffer.alloc(Math.min(sampleLimit, size));
  const { bytesRead } = await file.read(head, 0, head.length, 0);
  const sample = head.subarray(0, bytesRead);
  signal.throwIfAborted();
  if (sample.subarray(0, 2).toString('latin1') === 'PK') {
    const archive = await archiveDirectory(file, size, signal);
    signal.throwIfAborted();
    if (archive) return archive;
  }
  const truncated = bytesRead < size;
  try {
    const encoding =
      sample[0] === 255 && sample[1] === 254
        ? 'utf-16le'
        : sample[0] === 254 && sample[1] === 255
          ? 'utf-16be'
          : 'utf-8';
    const text = new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: truncated });
    if (!text.includes('\0')) return { kind: 'text', size, sample: text, truncated };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return {
    kind: 'binary',
    size,
    sample:
      sample
        .subarray(0, 256)
        .toString('hex')
        .match(/.{1,32}/g)
        ?.map((line) => line.match(/../g)!.join(' '))
        .join('\n') ?? '',
    truncated: size > 256,
  };
}
