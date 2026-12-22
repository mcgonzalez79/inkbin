// Writes supabase/functions/lookup/codecs.ts: the image codecs the lookup function uses to
// shrink covers, gzipped and in base64. Supabase can only deploy loose .wasm files when it
// bundles with Docker, so they travel inside the code instead. Run after changing the
// @jsquash versions (keep them the same here, in package.json and in cover.ts):
//   npm run codecs

import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const files = {
  JPEG_DECODER: '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm',
  PNG_DECODER: '@jsquash/png/codec/pkg/squoosh_png_bg.wasm',
  WEBP_DECODER: '@jsquash/webp/codec/dec/webp_dec.wasm',
  WEBP_ENCODER: '@jsquash/webp/codec/enc/webp_enc_simd.wasm',
  RESIZER: '@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm',
};

let out = '// Made by scripts/make-codecs.mjs (npm run codecs). Do not edit.\n// WebAssembly from the @jsquash packages (Apache License 2.0), gzipped, in base64.\n';
for (const [name, path] of Object.entries(files)) {
  const wasm = readFileSync(new URL(`../node_modules/${path}`, import.meta.url));
  out += `export const ${name} =\n  '${gzipSync(wasm, { level: 9 }).toString('base64')}';\n`;
}
writeFileSync(new URL('../supabase/functions/lookup/codecs.ts', import.meta.url), out);
console.log(`codecs.ts: ${Math.round(out.length / 1024)} KB`);
