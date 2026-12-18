// Draws the Inkbin logo SVGs and renders the PNG app icons.
// Run with `npm run icons`; output goes to app/public/brand/.
//
// The mark: four era-colored spines standing in a dark long box with a
// handle slot, drawn on the prototype's 92 x 80 grid (tiles are 120 units). Outlines get thicker as the icon
// gets smaller (3 at full size, 4 at 120 px, 5 at 60 px, 6 at 40 px).

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'public', 'brand');
mkdirSync(out, { recursive: true });

const INK = '#1B2230';
const BOARD = '#E8EBE5'; // app --bg token, chosen over the logo canvas's #DCD9D2
const RED = '#D6402E'; // app --hot token, chosen over the logo canvas's #D6372B
const ERA = { golden: '#D4B040', silver: '#AEB8C2', bronze: '#D09A62', modern: '#8DB89F' };

// Geometry copied from the Inkbin prototype's header logo (viewBox 0 0 92 80).
// Spines stand behind the box front and stop just inside it, so the slot stays clear.
const SPINES = [
  { x: 10, y: 14, h: 32, fill: ERA.golden },
  { x: 27, y: 26, h: 20, fill: ERA.silver },
  { x: 44, y: 6, h: 40, fill: ERA.bronze },
  { x: 61, y: 20, h: 26, fill: ERA.modern },
];

// Box front (x4 y42 82x34, r4) with the handle slot (x32 y54 26x9, r4.5) cut out
// (even-odd), so the slot shows whatever is behind the mark.
const BOX = 'M8 42 h74 a4 4 0 0 1 4 4 v26 a4 4 0 0 1 -4 4 h-74 a4 4 0 0 1 -4 -4 v-26 a4 4 0 0 1 4 -4 z';
const SLOT = 'M36.5 54 h17 a4.5 4.5 0 0 1 0 9 h-17 a4.5 4.5 0 0 1 0 -9 z';

function markBody({ stroke = 3, spineColors = true, ink = INK, outlines = true, handle = true } = {}) {
  const spines = SPINES.map((s) => {
    const fill = spineColors ? s.fill : 'none';
    const line = outlines ? ` stroke="${ink}" stroke-width="${stroke}" stroke-linejoin="round"` : '';
    return `<rect x="${s.x}" y="${s.y}" width="14" height="${s.h}" rx="2.5" fill="${fill}"${line}/>`;
  }).join('');
  const box = handle
    ? `<path d="${BOX} ${SLOT}" fill="${ink}" fill-rule="evenodd"/>`
    : `<path d="${BOX}" fill="${ink}"/>`;
  return `${spines}${box}`;
}

const svg = (body, viewBox = '0 0 92 80') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" role="img" aria-label="Inkbin">${body}</svg>\n`;

// Mark on a rounded tile (corner radius 22% of the width), shrunk to leave a margin.
const SQUARE = '0 0 120 120';
const centered = (body) => `<g transform="translate(18 25.5) scale(0.913)">${body}</g>`;
const tile = (bg, body) => `<rect width="120" height="120" rx="26.4" fill="${bg}"/>${centered(body)}`;

const files = {
  'inkbin-mark.svg': svg(markBody()),
  'inkbin-mark-dark.svg': svg(tile(BOARD, markBody({ stroke: 4 })), SQUARE),
  'inkbin-mark-ink.svg': svg(markBody({ spineColors: false, ink: INK })),
  'inkbin-mark-on-red.svg': svg(`<rect width="120" height="120" fill="${RED}"/>${centered(markBody({ spineColors: false, ink: '#FFFFFF' }))}`, SQUARE),
  'inkbin-app-icon.svg': svg(tile(BOARD, markBody({ stroke: 4 })), SQUARE),
  'inkbin-app-icon-dark.svg': svg(`<rect width="120" height="120" fill="#141922"/>${tile(BOARD, markBody({ stroke: 4 }))}`, SQUARE),
  'inkbin-favicon.svg': svg(markBody({ outlines: false, handle: false })),
};

for (const [name, content] of Object.entries(files)) {
  writeFileSync(join(out, name), content);
}

// PNG icons: Apple touch icon (180, full-bleed tile, iOS rounds it) and manifest icons.
const fullBleed = svg(`<rect width="120" height="120" fill="${BOARD}"/>${centered(markBody({ stroke: 4 }))}`, SQUARE);
const pngs = [
  ['inkbin-apple-touch-icon.png', 180, fullBleed],
  ['inkbin-icon-192.png', 192, fullBleed],
  ['inkbin-icon-512.png', 512, fullBleed],
];
for (const [name, size, content] of pngs) {
  await sharp(Buffer.from(content), { density: 72 * (size / 120) * 2 })
    .resize(size, size)
    .png()
    .toFile(join(out, name));
}

console.log(`Wrote ${Object.keys(files).length} SVGs and ${pngs.length} PNGs to ${out}`);
