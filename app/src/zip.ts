// A small ZIP writer and reader, for the complete backup. Files are stored as they are: the
// photos are compressed already, and the rest is small. The reader also takes compressed
// entries, since a computer that unpacks and repacks a backup compresses it.

const table = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** Names are UTF-8. */
const UTF8 = 0x0800;
const MAX_FILES = 65_534;
const MAX_BYTES = 0xfffffffe;

function record(size: number, fields: Array<[at: number, bytes: 2 | 4, value: number]>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  for (const [at, bytes, value] of fields) {
    if (bytes === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
  }
  return out;
}

/** Builds a ZIP one file at a time. Contents are handed over as Blobs, so photos needn't all stay in memory. */
export class ZipWriter {
  private parts: BlobPart[] = [];
  private central: Uint8Array<ArrayBuffer>[] = [];
  private offset = 0;
  private stamp: [time: number, date: number];

  constructor(now = new Date()) {
    this.stamp = [
      (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1),
      ((Math.max(now.getFullYear(), 1980) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(),
    ];
  }

  async add(name: string, content: Blob | string): Promise<void> {
    const blob = typeof content === 'string' ? new Blob([content]) : content;
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const path = new TextEncoder().encode(name);
    if (this.central.length >= MAX_FILES || this.offset + blob.size + path.length + 30 > MAX_BYTES) throw new Error('There is too much for one ZIP file.');
    const [time, date] = this.stamp;
    this.parts.push(
      record(30, [[0, 4, LOCAL], [4, 2, 20], [6, 2, UTF8], [10, 2, time], [12, 2, date], [14, 4, crc], [18, 4, blob.size], [22, 4, blob.size], [26, 2, path.length]]),
      path,
      blob,
    );
    const entry = new Uint8Array(46 + path.length);
    entry.set(
      record(46, [[0, 4, CENTRAL], [4, 2, 20], [6, 2, 20], [8, 2, UTF8], [12, 2, time], [14, 2, date], [16, 4, crc], [20, 4, blob.size], [24, 4, blob.size], [28, 2, path.length], [42, 4, this.offset]]),
    );
    entry.set(path, 46);
    this.central.push(entry);
    this.offset += 30 + path.length + blob.size;
  }

  finish(): Blob {
    const size = this.central.reduce((n, e) => n + e.length, 0);
    const n = this.central.length;
    const end = record(22, [[0, 4, END], [8, 2, n], [10, 2, n], [12, 4, size], [16, 4, this.offset]]);
    return new Blob([...this.parts, ...this.central, end], { type: 'application/zip' });
  }
}

const damaged = () => new Error('That ZIP file is damaged or isn\u2019t complete. Download it again and retry.');

/** Whether a file starts like a ZIP, whatever it is called. */
export async function isZip(file: Blob): Promise<boolean> {
  const b = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  return b[0] === 0x50 && b[1] === 0x4b;
}

/** The files in a ZIP by name. Each is read only when asked for, and checked against its checksum. */
export async function readZip(file: Blob): Promise<Map<string, () => Promise<Blob>>> {
  // The directory is at the end, before a comment of up to 64 KB.
  const tailAt = Math.max(0, file.size - 65_557);
  const tail = new DataView(await file.slice(tailAt).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) throw damaged();
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (start + size > file.size) throw damaged();

  const dir = new DataView(await file.slice(start, start + size).arrayBuffer());
  const out = new Map<string, () => Promise<Blob>>();
  for (let at = 0, i = 0; i < count; i++) {
    if (at + 46 > dir.byteLength || dir.getUint32(at, true) !== CENTRAL) throw damaged();
    const u16 = (o: number) => dir.getUint16(at + o, true);
    const u32 = (o: number) => dir.getUint32(at + o, true);
    const [method, crc, packed, full, nameLength, offset] = [u16(10), u32(16), u32(20), u32(24), u16(28), u32(42)];
    if (at + 46 + nameLength > dir.byteLength) throw damaged();
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, at + 46, nameLength));
    at += 46 + nameLength + u16(30) + u16(32);
    if (name.endsWith('/')) continue;
    out.set(name, async () => {
      const head = new DataView(await file.slice(offset, offset + 30).arrayBuffer());
      if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw damaged();
      const from = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
      const raw = file.slice(from, from + packed);
      if (method !== 0 && method !== 8) throw new Error('That ZIP file is packed in a way Inkbin can\u2019t read.');
      const bytes =
        method === 0
          ? await raw.arrayBuffer()
          : await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer().catch(() => {
              throw damaged();
            });
      if (bytes.byteLength !== full || crc32(new Uint8Array(bytes)) !== crc) throw damaged();
      return new Blob([bytes]);
    });
  }
  return out;
}
