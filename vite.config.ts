import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, '.', '');
    const isProd = mode === 'production';
    return {
      server: {
        port: 3000,
        host: '0.0.0.0',
      },
      base: './',
      plugins: [
        react(),
        VitePWA({
          registerType: 'autoUpdate',
          injectRegister: null,
          includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'fonts/Cairo-Regular.ttf', 'fonts/Cairo-Bold.ttf'],
          manifest: {
            id: '/',
            name: 'Soft Rose Modern Trade',
            short_name: 'Soft Rose',
            description: 'نظام إدارة المبيعات والمخزون والمنافسين لشركة Soft Rose',
            theme_color: '#0f172a',
            background_color: '#020617',
            display: 'standalone',
            orientation: 'portrait-primary',
            start_url: '/',
            scope: '/',
            dir: 'rtl',
            lang: 'ar',
            icons: [
              {
                src: '/pwa-192x192.png',
                sizes: '192x192',
                type: 'image/png',
                purpose: 'any',
              },
              {
                src: '/pwa-512x512.png',
                sizes: '512x512',
                type: 'image/png',
                purpose: 'any',
              },
              {
                src: '/pwa-maskable-512x512.png',
                sizes: '512x512',
                type: 'image/png',
                purpose: 'maskable',
              },
            ],
          },
          workbox: {
            skipWaiting: true,
            clientsClaim: true,
            cleanupOutdatedCaches: true,
            navigateFallback: null,
            navigateFallbackDenylist: [/\.json$/i, /firebaseio\.com/i],
            globPatterns: isProd ? ['**/*.{js,css,html,ico,png,svg,woff,woff2,ttf}'] : [],
            globIgnores: ['**/assets/aistudio/**', '**/node_modules/**'],
            maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
            runtimeCaching: [
              ...(isProd
                ? [
                    {
                      urlPattern: ({ request }: { request: Request }) => request.mode === 'navigate',
                      handler: 'NetworkFirst' as const,
                      options: {
                        cacheName: 'html-navigation-cache',
                        networkTimeoutSeconds: 3,
                        expiration: {
                          maxEntries: 10,
                          maxAgeSeconds: 60 * 60 * 24 * 30,
                        },
                        cacheableResponse: {
                          statuses: [200],
                        },
                      },
                    },
                    {
                      urlPattern: ({ url, request }: { url: URL; request: Request }) =>
                        url.origin === self.location.origin &&
                        !url.pathname.startsWith('/node_modules/') &&
                        !url.pathname.startsWith('/@') &&
                        !url.search.includes('v=') &&
                        !url.search.includes('t=') &&
                        (/^\/assets\/.+\.(?:js|css|mjs|png|jpg|jpeg|svg|webp|ico|woff|woff2|ttf)$/i.test(url.pathname) ||
                          /^\/(?:fonts\/)?[^/]+\.(?:png|jpg|jpeg|svg|webp|ico|woff|woff2|ttf)$/i.test(url.pathname)) &&
                        !/^\/(?:sw|registerSW)\.js$/i.test(url.pathname) &&
                        request.mode !== 'navigate',
                      handler: 'CacheFirst' as const,
                      options: {
                        cacheName: 'static-assets-immutable-cache',
                        expiration: {
                          maxEntries: 150,
                          maxAgeSeconds: 60 * 60 * 24 * 365,
                        },
                        cacheableResponse: {
                          statuses: [200],
                        },
                      },
                    },
                  ]
                : []),
              {
                urlPattern: /^https:\/\/.*firebaseio\.com\/.*/i,
                handler: 'NetworkOnly',
              },
              {
                urlPattern: /^https:\/\/(i\.)?ibb\.co\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'imgbb-permanent-images',
                  expiration: {
                    maxEntries: 500,
                    maxAgeSeconds: 31536000,
                  },
                  cacheableResponse: {
                    statuses: [200],
                  },
                },
              },
              {
                urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'google-fonts-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365,
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
              {
                urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'gstatic-fonts-cache',
                  expiration: {
                    maxEntries: 10,
                    maxAgeSeconds: 60 * 60 * 24 * 365,
                  },
                  cacheableResponse: {
                    statuses: [0, 200],
                  },
                },
              },
            ],
          },
          devOptions: {
            enabled: true,
            type: 'module',
          },
        }),
      ],
      resolve: {
        alias: {
          '@': path.resolve(__dirname, '.'),
        }
      }
    };
});
