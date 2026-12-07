import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'VJOY Estoque — Controle Físico',
        short_name: 'VJOY Estoque',
        description: 'Entrada, estoque, separação, conferência e expedição por bipagem',
        lang: 'pt-BR',
        start_url: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#0f172a',
        theme_color: '#0f4c81',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api/, /^\/socket\.io/],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,wasm}'],
        // leitor de PDF e desenho do .prn (Zebrash, 7 MB): só nas telas de etiqueta e no PC da impressora; baixam quando precisar
        globIgnores: ['**/node_modules/**/*', '**/pdf-*.js', '**/pdf.worker*', '**/zebrash*.wasm', '**/zpl-trabalhador*.js'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // ...mas, depois de usados uma vez (ex.: no PC da impressora), ficam guardados e funcionam sem internet
        runtimeCaching: [{
          urlPattern: /\/assets\/(zebrash-[\w-]+\.wasm|zpl-trabalhador-[\w-]+\.js|pdf[\w.-]*\.m?js)$/,
          handler: 'CacheFirst',
          options: { cacheName: 'vjoy-etiquetas', expiration: { maxEntries: 12 } },
        }, {
          // aviso de "estação desligada" mandado quando a tela da Estação de etiquetas fecha: o service worker entrega ele mesmo
          // (sem isto o Chrome perde o pedido feito no fechamento da página)
          urlPattern: /\/api\/estacao-etiquetas\/desligar$/,
          handler: 'NetworkOnly',
          method: 'POST',
        }],
      },
    }),
  ],
  server: {
    host: true,
    proxy: { '/api': process.env.API || 'http://localhost:3000', '/socket.io': { target: process.env.API || 'http://localhost:3000', ws: true } },
  },
  build: { chunkSizeWarningLimit: 1500 },
  worker: { format: 'es' },
});
