// Shrinks a cover for Inkbin's own copy: it fits within 400 x 600, keeps its shape, is never
// made larger, and is saved as WebP, usually 20 to 40 KB and never over 75 KB.
//
// Only loaded when a cover is copied (store.ts), so a plain lookup doesn't pay for the codecs.

import decodeJpeg, { init as initJpeg } from 'npm:@jsquash/jpeg@1.6.0/decode.js';
import decodePng, { init as initPng } from 'npm:@jsquash/png@3.1.1/decode.js';
import decodeWebp, { init as initWebpDecoder } from 'npm:@jsquash/webp@1.5.0/decode.js';
import encodeWebp, { init as initWebpEncoder } from 'npm:@jsquash/webp@1.5.0/encode.js';
import resize, { initResize } from 'npm:@jsquash/resize@2.1.1';
import { JPEG_DECODER, PNG_DECODER, RESIZER, WEBP_DECODER, WEBP_ENCODER } from './codecs.ts';

export const COVER_WIDTH = 400;
export const COVER_HEIGHT = 600;
export const MAX_COVER_BYTES = 75 * 1024;
/** Quality to try, best first, until the file is small enough. */
const QUALITIES = [80, 70, 60, 50, 40, 30];
/** Larger pictures than this are refused: decoded, they would not fit in the function's memory. */
const MAX_PIXELS = 24_000_000;

type Kind = 'jpeg' | 'png' | 'webp';
export interface Picture {
  bytes: Uint8Array;
  width: number;
  height: number;
}

// The codecs expect the browser's ImageData, which the server may not have.
if (!('ImageData' in globalThis)) {
  (globalThis as Record<string, unknown>).ImageData = class {
    constructor(
      readonly data: Uint8ClampedArray,
      readonly width: number,
      readonly height: number,
    ) {}
  };
}

async function unpack(base64: string): Promise<WebAssembly.Module> {
  const zipped = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const wasm = await new Response(new Blob([zipped]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return WebAssembly.compile(wasm);
}

/** Runs once per function start; a failed start is tried again by the next cover. */
const once = (start: () => Promise<unknown>) => {
  let started: Promise<unknown> | null = null;
  return () =>
    (started ??= start().catch((e) => {
      started = null;
      throw e;
    }));
};
const ready = {
  jpeg: once(async () => initJpeg(await unpack(JPEG_DECODER))),
  png: once(async () => initPng(await unpack(PNG_DECODER))),
  webp: once(async () => initWebpDecoder(await unpack(WEBP_DECODER))),
  output: once(async () => {
    await initResize(await unpack(RESIZER));
    await initWebpEncoder(await unpack(WEBP_ENCODER));
  }),
};

/** What the bytes really are, and their size, read from the start of the file without decoding it. */
export function inspect(b: Uint8Array): { kind: Kind; width: number; height: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const text = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  if (b.length > 24 && v.getUint32(0) === 0x89504e47 && text(12, 4) === 'IHDR') {
    return { kind: 'png', width: v.getUint32(16), height: v.getUint32(20) };
  }
  if (b.length > 30 && text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') {
    const chunk = text(12, 4);
    if (chunk === 'VP8X') {
      return { kind: 'webp', width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    }
    if (chunk === 'VP8L') {
      const bits = v.getUint32(21, true);
      return { kind: 'webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
    }
    if (chunk === 'VP8 ') return { kind: 'webp', width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
    return null;
  }
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    while (at + 9 < b.length) {
      if (b[at] !== 0xff) return null;
      const marker = b[at + 1];
      if (marker === 0xff) {
        at++; // padding
        continue;
      }
      // The frame headers (SOF), which hold the size. C4, C8 and CC are other things.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { kind: 'jpeg', width: v.getUint16(at + 7), height: v.getUint16(at + 5) };
      }
      at += 2 + v.getUint16(at + 2);
    }
  }
  return null;
}

/** The size that fits within the box, keeping the shape. Never larger than it was. */
export function fitWithin(width: number, height: number, maxWidth = COVER_WIDTH, maxHeight = COVER_HEIGHT) {
  const r = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * r)), height: Math.max(1, Math.round(height * r)) };
}

/** The small WebP for a cover. Throws when the file isn't a picture we can use. */
export async function shrinkCover(bytes: Uint8Array): Promise<Picture> {
  const info = inspect(bytes);
  if (!info || !info.width || !info.height) throw new Error('not a JPEG, PNG or WebP picture');
  if (info.width * info.height > MAX_PIXELS) throw new Error(`too large (${info.width} x ${info.height})`);

  await Promise.all([ready[info.kind](), ready.output()]);
  const file = bytes.slice().buffer;
  let full: ImageData;
  try {
    full = info.kind === 'jpeg' ? await decodeJpeg(file) : info.kind === 'png' ? await decodePng(file) : await decodeWebp(file);
  } catch (e) {
    // The codecs throw things that aren't errors, for example for a CMYK JPEG.
    throw new Error(`the ${info.kind} could not be read`, { cause: e });
  }
  const size = fitWithin(full.width, full.height);
  const small = size.width === full.width && size.height === full.height ? full : await resize(full, { ...size, method: 'lanczos3' });
  for (const quality of QUALITIES) {
    const out = new Uint8Array(await encodeWebp(small, { quality }));
    if (out.byteLength <= MAX_COVER_BYTES) return { bytes: out, ...size };
  }
  throw new Error('could not be made small enough');
}
