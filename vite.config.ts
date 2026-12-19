import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves the site from /<repo>/; set BASE_PATH in CI.
const base = process.env.BASE_PATH ?? '/';

export default defineConfig({
  root: 'app',
  base,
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
        background_color: '#E8EBE5',
        theme_color: '#E8EBE5',
        icons: [
          { src: 'brand/inkbin-icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'brand/inkbin-icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'brand/inkbin-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
});
