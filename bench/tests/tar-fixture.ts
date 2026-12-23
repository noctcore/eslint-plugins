/** Builds small tar archives the way `git archive` writes them, and ones it never would. */
export const SHA = 'a'.repeat(40);
export const TOP = `demo-${SHA}`;

export interface TarItem {
  readonly name: string;
  readonly prefix?: string;
  /** The ustar type flag; `0` (a file) by default. */
  readonly type?: string;
  readonly link?: string;
  readonly content?: string;
  /** Records of a pax header written before the entry. */
  readonly pax?: Readonly<Record<string, string>>;
}

function padded(bytes: Buffer): Buffer {
  return Buffer.concat([bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);
}

export function paxRecord(key: string, value: string): string {
  const body = Buffer.byteLength(` ${key}=${value}\n`);
  let length = body + 1;
  while (String(length).length + body !== length) length = String(length).length + body;
  return `${length} ${key}=${value}\n`;
}

/** One header block and its padded content. */
export function entryBytes({ name, prefix = '', type = '0', link = '', content = '' }: TarItem): Buffer {
  const header = Buffer.alloc(512);
  const bytes = Buffer.from(content);
  header.write(name, 0, 100);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  header.write(`${bytes.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.write('        ', 148);
  header.write(type, 156);
  header.write(link, 157, 100);
  header.write('ustar\x0000', 257);
  header.write(prefix, 345, 155);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return Buffer.concat([header, padded(bytes)]);
}

/** An archive whose global pax header names `comment` as its commit (null writes no such header). */
export function archive(items: readonly TarItem[], comment: string | null = SHA): Buffer {
  const blocks = comment === null ? [] : [entryBytes({ name: 'pax_global_header', type: 'g', content: paxRecord('comment', comment) })];
  for (const item of items) {
    // A name that does not fit the header goes to a pax record, as git does it.
    const long = Buffer.byteLength(item.name) > 100 ? { path: item.name } : {};
    const records = Object.entries({ ...long, ...item.pax });
    if (records.length > 0) blocks.push(entryBytes({ name: 'pax', type: 'x', content: records.map(([k, v]) => paxRecord(k, v)).join('') }));
    blocks.push(entryBytes(item));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}
