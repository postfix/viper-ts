// Reads one file whose real path was checked. It loads nothing of the `typescript` package, so verify.ts can
// use it for a run whose tools did not pass their check.
import { closeSync, constants, fstatSync, openSync, readlinkSync, readSync } from 'node:fs';

export type SnapshotReasonCode = 'INVALID_PROJECT' | 'INPUT_TOO_LARGE' | 'SOURCE_CHANGED';

export class SnapshotError extends Error {
  readonly reasonCode: SnapshotReasonCode;

  constructor(reasonCode: SnapshotReasonCode, message: string) {
    super(message);
    this.reasonCode = reasonCode;
  }
}

// The bytes of a file that was checked under this real path. Whatever has taken its place since
// is not read: it is not followed as a link, not waited for as a pipe, and not accepted elsewhere.
export function readChecked(real: string, limit = Infinity): Buffer {
  const exchanged = () => new SnapshotError('SOURCE_CHANGED', `changed during the run: ${real}`);
  let fd;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    // A link, nothing, or a socket where the file was.
    if (['ELOOP', 'ENOENT', 'ENOTDIR', 'ENXIO'].includes((error as NodeJS.ErrnoException).code!)) throw exchanged();
    throw error;
  }
  try {
    const stats = fstatSync(fd);
    // The descriptor's own path shows a link that replaced a folder above the file.
    if (!stats.isFile() || readlinkSync(`/proc/self/fd/${fd}`) !== real) throw exchanged();
    if (stats.size > limit) throw new SnapshotError('INPUT_TOO_LARGE', `${real} is larger than ${limit} bytes`);
    // Not readFileSync, which asks for the size again and follows a file that grew to any length.
    // One byte more shows that it did.
    const bytes = Buffer.alloc(stats.size + 1);
    let length = 0;
    for (let read; (read = readSync(fd, bytes, length, bytes.length - length, null)) > 0; ) length += read;
    if (length !== stats.size) throw exchanged();
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}
