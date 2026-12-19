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
