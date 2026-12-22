import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { crc32, isZip, readZip, ZipWriter } from './zip.ts';

const text = async (f?: () => Promise<Blob>) => (await f!()).text();

test('crc32 matches the published check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('a ZIP reads back, with names in any language and binary files', async () => {
  const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 251);
  const w = new ZipWriter(new Date(2026, 11, 22, 10, 30));
  await w.add('inkbin-backup.json', '{"a":"\u00e9"}');
  await w.add('photos/copy-1-400.webp', new Blob([bytes]));
  await w.add('na\u00efve.txt', '');
  const zip = w.finish();
  assert.equal(await isZip(zip), true);
  assert.equal(await isZip(new Blob(['{"format":1}'])), false);
  const files = await readZip(zip);
  assert.deepEqual([...files.keys()], ['inkbin-backup.json', 'photos/copy-1-400.webp', 'na\u00efve.txt']);
  assert.equal(await text(files.get('inkbin-backup.json')), '{"a":"\u00e9"}');
  assert.deepEqual(new Uint8Array(await (await files.get('photos/copy-1-400.webp')!()).arrayBuffer()), bytes);
});

test('entries another program compressed can be read', async () => {
  // Turn a stored entry into a compressed one by hand.
  const plain = new TextEncoder().encode('hello '.repeat(200));
  const packed = deflateRawSync(plain);
  const name = new TextEncoder().encode('a.txt');
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(8, 8, true);
  local.setUint16(26, name.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(10, 8, true);
  central.setUint32(16, crc32(plain), true);
  central.setUint32(20, packed.length, true);
  central.setUint32(24, plain.length, true);
  central.setUint16(28, name.length, true);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, 46 + name.length, true);
  end.setUint32(16, 30 + name.length + packed.length, true);
  const files = await readZip(new Blob([local, name, packed, central, name, end]));
  assert.equal(await text(files.get('a.txt')), 'hello '.repeat(200));
});

test('a cut-off or changed ZIP is refused', async () => {
  const w = new ZipWriter();
  await w.add('a.txt', 'some text');
  const zip = w.finish();
  await assert.rejects(readZip(zip.slice(0, zip.size - 30)), /damaged/);
  const bytes = new Uint8Array(await zip.arrayBuffer());
  bytes[36] ^= 1;
  await assert.rejects((await readZip(new Blob([bytes]))).get('a.txt')!(), /damaged/);
});
