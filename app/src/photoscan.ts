// Barcode photo: one photo of 6 to 8 comics laid flat, barcodes showing. Every barcode
// in it is read and queued, the same as in continuous scan. No AI is used.

import { describeBarcode, parseComicBarcode, type ComicBarcode } from './barcode';
import { decode, warmUpDecoder, type DecodedBarcode } from './decoder';
import { h } from './dom';
import { enqueue } from './queue';
import { boxPicker, summaryScreen } from './scan';

interface Found {
  code: DecodedBarcode;
  barcode: ComicBarcode;
  checkbox: HTMLInputElement;
}

/** Draws the photo into a canvas no larger than maxSide, and returns its pixels. */
async function loadPhoto(file: File, maxSide: number): Promise<{ canvas: HTMLCanvasElement; image: ImageData; scale: number }> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return { canvas, image: ctx.getImageData(0, 0, canvas.width, canvas.height), scale };
}

/** Reads every barcode, trying a larger copy of the photo if the first pass finds nothing. */
async function readPhoto(file: File) {
  let photo = await loadPhoto(file, 3000);
  let codes = await decode(photo.image, true);
  if (!codes.length && photo.scale < 1) {
    photo = await loadPhoto(file, 5000);
    codes = await decode(photo.image, true);
  }
  return { canvas: photo.canvas, codes };
}

/** Outlines each barcode on the photo and numbers it; amber when the add-on wasn't read. */
function markUp(canvas: HTMLCanvasElement, found: Found[]) {
  const ctx = canvas.getContext('2d')!;
  const line = Math.max(3, canvas.width / 300);
  found.forEach((f, i) => {
    const color = f.barcode.addOn ? '#2e9d57' : '#e0a400';
    ctx.lineWidth = line;
    ctx.strokeStyle = color;
    ctx.beginPath();
    f.code.box.forEach((p, j) => (j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    ctx.stroke();
    const x = Math.min(...f.code.box.map((p) => p.x));
    const y = Math.min(...f.code.box.map((p) => p.y));
    const size = line * 9;
    ctx.fillStyle = color;
    ctx.fillRect(x, y - size, size * 1.3, size);
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${size * 0.8}px sans-serif`;
    ctx.fillText(String(i + 1), x + size * 0.25, y - size * 0.2);
  });
}

export async function photoScanScreen(root: HTMLElement, back: () => void) {
  warmUpDecoder();
  const picker = await boxPicker();
  const results = h('section', { class: 'results', 'aria-live': 'polite' });

  const fileInput = (capture: boolean) => {
    const input = h('input', { type: 'file', accept: 'image/*', class: 'visually-hidden', ...(capture ? { capture: 'environment' } : {}) }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) void handle(file);
    });
    return input;
  };
  const take = fileInput(true);
  const choose = fileInput(false);

  const handle = async (file: File) => {
    results.replaceChildren(h('p', { class: 'muted' }, 'Reading barcodes\u2026'));
    let read: Awaited<ReturnType<typeof readPhoto>>;
    try {
      read = await readPhoto(file);
    } catch (e) {
      console.error('photo read failed', e);
      results.replaceChildren(h('p', { class: 'error', role: 'alert' }, 'That photo could not be read. Try a JPEG or PNG.'));
      return;
    }
    const seen = new Set<string>();
    const found: Found[] = [];
    let notComic = 0;
    const parsed = read.codes.map((code) => ({ code, barcode: parseComicBarcode(code.text, code.addOn) }));
    // The reader can report a barcode twice, with and without its add-on: keep the full one.
    const withAddOn = new Set(parsed.flatMap((p) => (p.barcode?.addOn ? [p.barcode.upc] : [])));
    for (const { code, barcode } of parsed) {
      if (!barcode) {
        notComic++;
        continue;
      }
      if (!barcode.addOn && withAddOn.has(barcode.upc)) continue;
      if (seen.has(barcode.digits)) continue;
      seen.add(barcode.digits);
      const checkbox = h('input', { type: 'checkbox' }) as HTMLInputElement;
      checkbox.checked = Boolean(barcode.addOn);
      found.push({ code, barcode, checkbox });
    }
    // Number them in reading order: top to bottom, then left to right.
    const top = (f: Found) => Math.min(...f.code.box.map((p) => p.y));
    const left = (f: Found) => Math.min(...f.code.box.map((p) => p.x));
    const rowH = read.canvas.height / 8;
    found.sort((a, b) => Math.round(top(a) / rowH) - Math.round(top(b) / rowH) || left(a) - left(b));
    markUp(read.canvas, found);
    read.canvas.className = 'photo-preview';

    if (!found.length) {
      results.replaceChildren(
        read.canvas,
        h(
          'p',
          { class: 'error', role: 'alert' },
          notComic
            ? 'The barcodes in this photo aren\u2019t comic barcodes (books and trade paperbacks use ISBNs).'
            : 'No barcodes were read. Get a little closer, avoid glare on the bags, and make sure the photo is sharp.',
        ),
      );
      return;
    }

    const addBtn = h('button', { class: 'btn btn--primary btn--block', type: 'button' }) as HTMLButtonElement;
    const label = () => {
      const n = found.filter((f) => f.checkbox.checked).length;
      addBtn.textContent = `Add ${n} comic${n === 1 ? '' : 's'}`;
      addBtn.disabled = n === 0;
    };
    found.forEach((f) => f.checkbox.addEventListener('change', label));
    label();
    addBtn.addEventListener('click', () => {
      const session = `p-${Date.now().toString(36)}`;
      for (const f of found) if (f.checkbox.checked) enqueue(f.barcode.digits, picker.value(), session);
      void summaryScreen(root, session, 0, back);
    });

    const missingAddOn = found.filter((f) => !f.barcode.addOn).length;
    results.replaceChildren(
      read.canvas,
      h('h2', {}, `${found.length} barcode${found.length === 1 ? '' : 's'} found`),
      h(
        'ol',
        { class: 'photo-found' },
        ...found.map((f) =>
          h(
            'li',
            {},
            h(
              'label',
              { class: 'check' },
              f.checkbox,
              h(
                'span',
                {},
                h('strong', {}, describeBarcode(f.barcode)),
                h('span', { class: 'muted' }, f.barcode.addOn ? ` ${f.barcode.upc} ${f.barcode.addOn}` : ' The 5-digit code wasn\u2019t read'),
              ),
            ),
          ),
        ),
      ),
      missingAddOn
        ? h(
            'p',
            { class: 'muted' },
            'Amber barcodes were read without their 5-digit code, so the issue can\u2019t be told apart. Tick them to add them for review anyway, or scan those comics again.',
          )
        : '',
      h(
        'p',
        { class: 'muted' },
        'Count the comics in the photo. Any without a green or amber box had no readable barcode: set them aside for a cover photo or Type and tap.',
      ),
      addBtn,
    );
  };

  root.replaceChildren(
    h(
      'header',
      { class: 'screen-header' },
      h('button', { class: 'btn', type: 'button', onclick: back }, '\u2190 Back'),
      h('h2', {}, 'Barcode photo'),
    ),
    h(
      'main',
      {},
      h(
        'div',
        { class: 'card' },
        h('p', {}, 'Lay 6 to 8 comics flat with their barcodes showing, and take one photo from straight above.'),
        picker.el,
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn btn--primary btn--block', type: 'button', onclick: () => take.click() }, 'Take photo'),
          h('button', { class: 'btn btn--block', type: 'button', onclick: () => choose.click() }, 'Choose photo'),
        ),
        take,
        choose,
      ),
      results,
    ),
  );
}
