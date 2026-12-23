/**
 * A small streaming reader for the tar archives GitHub serves for a commit:
 * ustar headers plus pax records, nothing else. It never writes a file and
 * never follows a link; it hands names and, for the entries the caller asks
 * for, bytes.
 *
 * It refuses what a `git archive` never produces instead of guessing: a name
 * that is absolute, holds a `..`, `.` or empty segment or a NUL, a header whose
 * checksum is wrong, an entry type it does not know, and an archive that ends
 * before its end marker.
 */
import { RefusedDownload } from './download';

const BLOCK = 512;
/** A pax record holds a path or a comment; anything larger is not one of ours. */
const MAX_PAX_BYTES = 64 * 1024;

export type TarEntryType = 'file' | 'directory' | 'link';

export interface TarEntry {
  /** The full name in the archive, `/`-separated, without a trailing slash. */
  readonly name: string;
  readonly type: TarEntryType;
  readonly size: number;
}

export interface TarHandlers {
  /** Called for every entry; true asks for the bytes of a file. */
  readonly wants: (entry: TarEntry) => boolean;
  readonly file: (entry: TarEntry, bytes: Buffer) => void;
}

/** Hands out exact byte counts from a stream of chunks, holding at most what was asked for plus one chunk. */
class ByteReader {
  private readonly iterator: AsyncIterator<Uint8Array>;
  private chunk: Buffer = Buffer.alloc(0);
  private total = 0;

  constructor(chunks: AsyncIterable<Uint8Array>, private readonly maxBytes: number) {
    this.iterator = chunks[Symbol.asyncIterator]();
  }

  /** Makes sure the current chunk has unread bytes; false at the end of the stream. */
  private async fill(): Promise<boolean> {
    while (this.chunk.length === 0) {
      const next = await this.iterator.next();
      if (next.done === true) return false;
      this.total += next.value.byteLength;
      if (this.total > this.maxBytes) throw new RefusedDownload(`unpacks to more than ${this.maxBytes} bytes`);
      this.chunk = Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
    }
    return true;
  }

  /** Consumes `size` bytes, handing each piece to `piece`. */
  private async consume(size: number, piece?: (bytes: Buffer) => void): Promise<void> {
    let left = size;
    while (left > 0) {
      if (!(await this.fill())) throw new RefusedDownload('the archive is truncated');
      const part = this.chunk.subarray(0, left);
      piece?.(part);
      this.chunk = this.chunk.subarray(part.length);
      left -= part.length;
    }
  }

  async take(size: number): Promise<Buffer> {
    const pieces: Buffer[] = [];
    await this.consume(size, (bytes) => pieces.push(bytes));
    return Buffer.concat(pieces);
  }

  async skip(size: number): Promise<void> {
    await this.consume(size);
  }

  /** Reads to the end of the stream, so a cut or corrupt tail still surfaces. */
  async drain(): Promise<void> {
    while (await this.fill()) this.chunk = Buffer.alloc(0);
  }
}

/** A NUL-padded text field. Bytes after the first NUL are refused: they would hide part of the name. */
function text(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  if (end === -1) return field.toString('utf8');
  if (field.subarray(end).some((byte) => byte !== 0)) throw new RefusedDownload('an entry name holds a NUL');
  return field.toString('utf8', 0, end);
}

function octal(header: Buffer, start: number, length: number, what: string): number {
  const digits = header.toString('latin1', start, start + length).replace(/[\0 ]+$/u, '').trimStart();
  if (!/^[0-7]+$/u.test(digits)) throw new RefusedDownload(`a header has a malformed ${what}`);
  return Number.parseInt(digits, 8);
}

function verifyChecksum(header: Buffer): void {
  const expected = octal(header, 148, 8, 'checksum');
  // The checksum field itself counts as eight spaces.
  const sum = header.reduce((total, byte, i) => total + (i >= 148 && i < 156 ? 0x20 : byte), 0);
  if (sum !== expected) throw new RefusedDownload('a header checksum does not match');
}

/** `<length> <key>=<value>\n` records, where the length counts the whole record in bytes. */
export function parsePax(bytes: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    const digits = space === -1 ? '' : bytes.toString('latin1', at, space);
    const length = /^[1-9]\d{0,6}$/u.test(digits) ? Number(digits) : 0;
    const record = bytes.subarray(space + 1, at + length);
    const equals = record.indexOf(0x3d);
    if (length === 0 || at + length > bytes.length || equals < 1 || record.at(-1) !== 0x0a) {
      throw new RefusedDownload('a pax record is malformed');
    }
    records.set(record.toString('utf8', 0, equals), record.toString('utf8', equals + 1, record.length - 1));
    at += length;
  }
  return records;
}

/** Whether a name stays inside the directory it is joined to: relative, `/`-separated, no empty, `.` or `..` segment, no NUL. */
export function isContainedPath(name: string): boolean {
  return !name.includes('\0') && name.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function entryType(flag: string): TarEntryType {
  if (flag === '0' || flag === '\0') return 'file';
  if (flag === '5') return 'directory';
  if (flag === '1' || flag === '2') return 'link';
  throw new RefusedDownload(`an entry has the type "${flag}", which a source archive does not hold`);
}

/**
 * Reads an uncompressed tar stream, calling the handlers in archive order.
 * Returns the `comment` of the global pax header, where `git archive` writes
 * the commit SHA, or null when there is none.
 */
export async function readTar(chunks: AsyncIterable<Uint8Array>, maxBytes: number, handlers: TarHandlers): Promise<string | null> {
  const reader = new ByteReader(chunks, maxBytes);
  let comment: string | null = null;
  let pax = new Map<string, string>();
  for (;;) {
    const header = await reader.take(BLOCK);
    if (header.every((byte) => byte === 0)) {
      const second = await reader.take(BLOCK);
      if (!second.every((byte) => byte === 0)) throw new RefusedDownload('the archive has a stray empty block');
      await reader.drain();
      return comment;
    }
    verifyChecksum(header);
    if (header.toString('latin1', 257, 262) !== 'ustar') throw new RefusedDownload('an entry has no ustar header');
    const declared = octal(header, 124, 12, 'size');
    const flag = header.toString('latin1', 156, 157);
    const padding = (size: number): number => (BLOCK - (size % BLOCK)) % BLOCK;
    if (flag === 'g' || flag === 'x') {
      if (declared > MAX_PAX_BYTES) throw new RefusedDownload('a pax header is too large');
      const records = parsePax(await reader.take(declared));
      await reader.skip(padding(declared));
      if (flag === 'x') pax = records;
      else comment = records.get('comment') ?? comment;
      continue;
    }
    const prefix = text(header, 345, 155);
    const plain = text(header, 0, 100);
    const name = (pax.get('path') ?? (prefix === '' ? plain : `${prefix}/${plain}`)).replace(/\/$/u, '');
    const type = entryType(flag);
    const paxSize = pax.get('size');
    if (paxSize !== undefined && !/^\d{1,15}$/u.test(paxSize)) throw new RefusedDownload('a pax record has a malformed size');
    const size = paxSize === undefined ? declared : Number(paxSize);
    pax = new Map();
    if (!isContainedPath(name)) throw new RefusedDownload(`an entry name leaves the archive: ${JSON.stringify(name)}`);
    const entry: TarEntry = { name, type, size };
    if (handlers.wants(entry) && type === 'file') handlers.file(entry, await reader.take(size));
    else await reader.skip(size);
    await reader.skip(padding(size));
  }
}
