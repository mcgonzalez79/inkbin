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
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png,woff2,wasm}'] },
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
        shortcuts: [{ name: 'Check comics', short_name: 'Check', url: `${base}#/shop`, icons: [{ src: 'brand/inkbin-icon-192.png', sizes: '192x192', type: 'image/png' }] }],
        icons: [
          { src: 'brand/inkbin-icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'brand/inkbin-icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'brand/inkbin-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
});
