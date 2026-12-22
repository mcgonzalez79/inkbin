import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Short commit id for the About section: GitHub's, else the local checkout's, else none.
function commit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

// Where the site is served from: "/" on app.inkbin.io, "/inkbin/" on github.io.
// The deploy workflow sets BASE_PATH from GitHub's Pages settings.
const base = process.env.BASE_PATH ?? '/';

/**
 * Keeps pictures from Supabase storage on the phone after the first time. Their links change
 * (a new token each time), but a path always has the same picture, so they are kept by path.
 * Signing out deletes both (forgetPictures in library.ts).
 */
const keepPictures = (bucket: 'covers' | 'photos', maxEntries: number) => ({
  // Workbox copies these functions into the service worker as text: nothing from outside them works there.
  urlPattern: new RegExp(`^https?://[^/]+/storage/v1/object/sign/${bucket}/`),
  handler: 'CacheFirst' as const,
  options: {
    cacheName: `inkbin-${bucket}`,
    cacheableResponse: { statuses: [200] },
    expiration: { maxEntries, maxAgeSeconds: 365 * 86_400, purgeOnQuotaError: true },
    plugins: [
      {
        cacheKeyWillBeUsed: async ({ request }: { request: Request }) => request.url.split('?')[0],
        // <img> asks in a way that hides the answer's status and size from the service worker; ask openly instead.
        requestWillFetch: async ({ request }: { request: Request }) => new Request(request.url, { mode: 'cors', credentials: 'omit' }),
      },
    ],
  },
});

export default defineConfig({
  root: 'app',
  base,
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __APP_COMMIT__: JSON.stringify(commit()),
    __APP_BUILT__: JSON.stringify(new Date().toISOString()),
  },
  envDir: '..',
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,wasm}'],
        // At 20 to 40 KB each, 3,000 covers take about 100 MB at most.
        runtimeCaching: [keepPictures('covers', 3000), keepPictures('photos', 500)],
      },
      includeAssets: ['brand/*.svg', 'brand/*.png'],
      manifest: {
        name: 'Inkbin',
        short_name: 'Inkbin',
        description: 'Snap it. Bin it. Sort it.',
        display: 'standalone',
        start_url: base,
        scope: base,
        background_color: '#EFE6D2',
        theme_color: '#EFE6D2',
        // Long-press the app's icon (Android) to go straight to Shop mode.
        shortcuts: [{ name: 'Check comics', short_name: 'Check', url: `${base}#/check`, icons: [{ src: 'brand/inkbin-icon-192.png', sizes: '192x192', type: 'image/png' }] }],
        icons: [
          { src: 'brand/inkbin-icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'brand/inkbin-icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'brand/inkbin-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
});
