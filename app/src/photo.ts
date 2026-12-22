// The owner's own cover photos: made small on the phone before they are uploaded, so the
// original never leaves it. Two sizes are kept: one for lists and cards (the same size as the
// stock covers), and a larger one that only the full-size view loads.

/** Both sizes are named after the first: ...-400.webp and ...-1200.webp (or .jpg). */
const SMALL = '-400.';
const LARGE = '-1200.';
const SMALL_NAME = /-400\.(webp|jpg)$/;

export interface Size {
  width: number;
  height: number;
}

interface Target {
  box: Size;
  /** Largest file, in bytes. Quality steps down until it fits. */
  limit: number;
}
export const SMALL_TARGET: Target = { box: { width: 400, height: 600 }, limit: 75 * 1024 };
export const LARGE_TARGET: Target = { box: { width: 1200, height: 1200 }, limit: 400 * 1024 };
export const QUALITIES = [0.8, 0.7, 0.6, 0.5, 0.4, 0.3];

/** Paths never get a different picture, so phones may keep one for a year. */
export const CACHE_SECONDS = '31536000';

/** The size that fits within the box, keeping the shape. Never larger than it was. */
export function fitWithin(from: Size, box: Size): Size {
  const r = Math.min(1, box.width / from.width, box.height / from.height);
  return { width: Math.max(1, Math.round(from.width * r)), height: Math.max(1, Math.round(from.height * r)) };
}

/** False for photos added before milestone 10.7, which have one size only. */
export const hasTwoSizes = (path: string) => SMALL_NAME.test(path);

/** The larger copy of a photo, or null when there is none. */
export const largePhoto = (path: string): string | null => (hasTwoSizes(path) ? path.replace(SMALL_NAME, `${LARGE}$1`) : null);

/** Every stored file of a photo, for deleting it. */
export const photoFiles = (path: string): string[] => {
  const large = largePhoto(path);
  return large ? [path, large] : [path];
};

/** Names for a new photo. */
export const photoNames = (base: string, ext: 'webp' | 'jpg') => ({ small: `${base}${SMALL}${ext}`, large: `${base}${LARGE}${ext}` });

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read that photo.'))), type, quality));

function draw(source: CanvasImageSource, size: Size): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, size.width, size.height);
  return canvas;
}

/** Scales down by halves first: one big step leaves jagged lines in some browsers. */
function scale(source: CanvasImageSource, from: Size, to: Size): HTMLCanvasElement {
  let [now, size] = [source, from];
  while (size.width > to.width * 2) {
    size = { width: Math.ceil(size.width / 2), height: Math.ceil(size.height / 2) };
    now = draw(now, size);
  }
  return draw(now, to);
}

async function encode(canvas: HTMLCanvasElement, type: string, limit: number): Promise<Blob> {
  let blob: Blob | null = null;
  for (const q of QUALITIES) {
    blob = await toBlob(canvas, type, q);
    if (blob.size <= limit) break;
  }
  return blob!;
}

/** Both sizes of a photo, as WebP, or as JPEG where the browser can't write WebP (Safari). */
export async function shrinkPhoto(file: Blob): Promise<{ small: Blob; large: Blob; ext: 'webp' | 'jpg' }> {
  const img = await createImageBitmap(file).catch(() => {
    throw new Error('Could not read that photo.');
  });
  const large = scale(img, img, fitWithin(img, LARGE_TARGET.box));
  const small = scale(large, large, fitWithin(img, SMALL_TARGET.box));
  img.close();
  // A browser that can't write WebP hands back a PNG instead of failing.
  const webp = (await toBlob(small, 'image/webp', 0.8)).type === 'image/webp';
  const type = webp ? 'image/webp' : 'image/jpeg';
  return {
    small: await encode(small, type, SMALL_TARGET.limit),
    large: await encode(large, type, LARGE_TARGET.limit),
    ext: webp ? 'webp' : 'jpg',
  };
}
