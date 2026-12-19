// Talks to the barcode worker. One worker for the whole app, started on first use.

import type { DecodeResponse, DecodedBarcode } from './decode.worker';

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (codes: DecodedBarcode[]) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./decode.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<DecodeResponse>) => {
    const r = event.data;
    const w = waiting.get(r.id);
    if (!w) return;
    waiting.delete(r.id);
    if ('error' in r) w.reject(new Error(r.error));
    else w.resolve(r.codes);
  };
  worker.onerror = (event) => {
    for (const w of waiting.values()) w.reject(new Error(event.message || 'The barcode reader failed to load.'));
    waiting.clear();
  };
  return worker;
}

/** Reads every barcode in the image. The image's pixels are handed to the worker (transferred). */
export function decode(image: ImageData, still = false): Promise<DecodedBarcode[]> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, image, still }, [image.data.buffer]);
  });
}

/** Starts the worker and its WebAssembly early, so the first frame isn't slow. */
export function warmUpDecoder() {
  void decode(new ImageData(8, 8)).catch(() => undefined);
}

export type { DecodedBarcode };

/**
 * Looks again, closer, for a barcode's add-on. The 5-digit code is small and easy to miss
 * in a whole frame or photo, so this crops the area around the barcode and to its right
 * from the full-resolution source, enlarges it, and reads that.
 * box is the barcode's corners in source pixels. Returns the add-on, or null.
 */
export async function readAddOnNear(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  box: { x: number; y: number }[],
): Promise<{ text: string; addOn: string } | null> {
  const xs = box.map((p) => p.x);
  const ys = box.map((p) => p.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const w = maxX - minX;
  if (w < 20 || Math.max(...ys) - Math.min(...ys) > w) return null; // tiny, or turned on its side
  const cy = ys.reduce((a, b) => a + b, 0) / ys.length;
  const x0 = Math.max(0, minX - 0.15 * w);
  const x1 = Math.min(sourceWidth, maxX + 0.8 * w);
  const y0 = Math.max(0, cy - 0.6 * w);
  const y1 = Math.min(sourceHeight, cy + 0.6 * w);
  const scale = Math.min(3, 1600 / (x1 - x0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((x1 - x0) * scale);
  canvas.height = Math.round((y1 - y0) * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, x0, y0, x1 - x0, y1 - y0, 0, 0, canvas.width, canvas.height);
  const codes = await decode(ctx.getImageData(0, 0, canvas.width, canvas.height), true);
  const hit = codes.find((c) => c.addOn);
  return hit ? { text: hit.text, addOn: hit.addOn! } : null;
}
