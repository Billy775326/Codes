import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { AppError } from '../shared/errors.js';

export async function withPreviewFile<T>(
  path: string,
  read: (file: FileHandle, size: number) => Promise<T>,
) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if ((await realpath(`/proc/self/fd/${file.fd}`)) !== path)
      throw new AppError('FILE_CHANGED', 'The selected file changed. Open it again.', 409);
    if (!info.isFile()) throw new AppError('FILE_TYPE', 'Choose a regular file or directory.', 415);
    return await read(file, info.size);
  } finally {
    await file.close();
  }
}
