// Barcode reading off the main thread, so the camera preview stays smooth.
// Uses zxing-cpp compiled to WebAssembly (zxing-wasm), bundled with the app rather than
// fetched from a CDN, because the browser's own BarcodeDetector is missing on many phones
// and doesn't read the 5-digit add-on.

import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

prepareZXingModule({
  overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
});

export interface DecodeRequest {
  id: number;
  image: ImageData;
  /** A still photo: look harder and allow many barcodes. */
  still?: boolean;
}

export interface DecodedBarcode {
  /** The main code's digits (EAN-13 text, so a UPC-A has a leading 0). */
  text: string;
  /** The 5-digit add-on, when read. */
  addOn: string | null;
  /** Corners in image pixels. */
  box: { x: number; y: number }[];
}

export type DecodeResponse = { id: number; codes: DecodedBarcode[] } | { id: number; error: string };

const live: ReaderOptions = {
  formats: ['EAN13', 'UPCA'],
  eanAddOnSymbol: 'Read',
  maxNumberOfSymbols: 4,
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  tryDownscale: true,
};
const still: ReaderOptions = { ...live, maxNumberOfSymbols: 40 };

self.onmessage = async (event: MessageEvent<DecodeRequest>) => {
  const { id, image } = event.data;
  try {
    const results = await readBarcodes(image, event.data.still ? still : live);
    const codes = results
      .filter((r) => r.isValid)
      .map((r): DecodedBarcode => {
        let addOn: string | null = null;
        try {
          addOn = (JSON.parse(r.extra || '{}') as { EanAddOn?: string }).EanAddOn ?? null;
        } catch {
          addOn = null;
        }
        const main = addOn && r.text.endsWith(addOn) && r.text.length > 13 ? r.text.slice(0, -addOn.length) : r.text;
        const p = r.position;
        return { text: main, addOn: addOn && addOn.length === 5 ? addOn : null, box: [p.topLeft, p.topRight, p.bottomRight, p.bottomLeft] };
      });
    self.postMessage({ id, codes } satisfies DecodeResponse);
  } catch (e) {
    self.postMessage({ id, error: e instanceof Error ? e.message : String(e) } satisfies DecodeResponse);
  }
};
