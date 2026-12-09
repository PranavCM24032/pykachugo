import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

function resolveSiteOrigin(): string {
  const raw =
    process.env.VITE_SITE_URL ||
    process.env.SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : '') ||
    (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '') ||
    process.env.URL ||
    process.env.CF_PAGES_URL ||
    process.env.APP_URL ||
    '';

  const cleaned = raw.trim().replace(/\/+$/, '');
  if (cleaned.startsWith('https://ais-dev-')) {
    return cleaned.replace('https://ais-dev-', 'https://ais-pre-');
  }
  return cleaned;
}

function ogMetaOriginPlugin(): Plugin {
  return {
    name: 'og-meta-origin',
    transformIndexHtml(html) {
      return html.replace(/__SITE_URL__/g, resolveSiteOrigin());
    },
  };
}

const VIRTUAL_DEV_SW_ENTRY = '/@vite-plugin-pwa/pwa-entry-point-loaded';
const RESOLVED_SAFE_DEV_SW_ENTRY = '\0safe-pwa-entry-point-loaded';

function devPwaHmrGuardPlugin(enableDevPwa: boolean): Plugin {
  return {
    name: 'dev-pwa-hmr-guard',
    enforce: 'pre',
    apply: 'serve',
    resolveId(id) {
      if (!enableDevPwa && id === VIRTUAL_DEV_SW_ENTRY) {
        return RESOLVED_SAFE_DEV_SW_ENTRY;
      }
      return null;
    },
    load(id) {
      if (!enableDevPwa && id === RESOLVED_SAFE_DEV_SW_ENTRY) {
        return 'export default function registerDevSW() {}\n';
      }
      return null;
    },
    configureServer(server) {
      if (enableDevPwa) return;
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        if (pathname === '/dev-sw.js') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          res.end(
            `self.addEventListener('install', () => self.skipWaiting());\n` +
              `self.addEventListener('activate', async () => {\n` +
              `  try {\n` +
              `    const keys = await caches.keys();\n` +
              `    await Promise.all(keys.map((k) => caches.delete(k)));\n` +
              `    await self.registration.unregister();\n` +
              `  } catch {}\n` +
              `});\n`,
          );
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig(({mode}) => {
  const loadedEnv = loadEnv(mode, process.cwd(), '');
  const pickPublicEnv = (...names: string[]): string => {
    for (const name of names) {
      const val = String(process.env[name] ?? loadedEnv[name] ?? '').trim();
      if (val) return val;
    }
    return '';
  };
  // Forward ONLY public Supabase URL + publishable/anon key (never secret/service_role keys)
  const resolvedSupabaseUrl = pickPublicEnv('VITE_SUPABASE_URL', 'SUPABASE_URL')
    .replace(/\/+$/, '')
    .replace(/\/rest\/v1$/i, '');
  const resolvedSupabasePubKey = pickPublicEnv(
    'VITE_SUPABASE_PUBLISHABLE_KEY',
    'VITE_SUPABASE_ANON_KEY',
    'VITE_SUPABASE_KEY',
    'SUPABASE_PUBLISHABLE_KEY',
    'SUPABASE_ANON_KEY'
  );
  const enableDevPwa =
    process.env.VITE_PWA_DEV === 'true' && process.env.DISABLE_HMR !== 'true';
  return {
    define: {
      ...(resolvedSupabaseUrl
        ? {'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(resolvedSupabaseUrl)}
        : {}),
      ...(resolvedSupabasePubKey
        ? {'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify(resolvedSupabasePubKey)}
        : {}),
    },
    plugins: [
      react(),
      tailwindcss(),
      ogMetaOriginPlugin(),
      devPwaHmrGuardPlugin(enableDevPwa),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [],
        manifest: {
          id: '/',
          name: 'Pykachu Go',
          short_name: 'PykachuGo',
          description:
            'Decode the code. Capture Pikachu. A Pokédex-styled binary signal decryption hunt.',
          theme_color: '#050810',
          background_color: '#050810',
          display: 'standalone',
          orientation: 'portrait',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pokeball-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pokeball-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pokeball-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,jpg,webp,woff,woff2,mp3,mp4,m4a,json}'],
          globIgnores: ['**/og-card.jpg', '**/aistudio/**'],
          dontCacheBustURLsMatching: /-[a-zA-Z0-9_-]{8}\.\w+$/,
          maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/[a-z0-9-]+\.supabase\.co\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /\/api\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^https:\/\/play\.pokemonshowdown\.com\/audio\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'bgm-audio-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/raw\.githubusercontent\.com\/PokeAPI\/sprites\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'pokeapi-sprites-cache',
                expiration: {
                  maxEntries: 250,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'cdn-icons-cache',
                expiration: {
                  maxEntries: 50,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
                cacheableResponse: {
                  statuses: [0, 200],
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
                  maxEntries: 20,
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
          enabled: enableDevPwa,
          type: 'module',
          navigateFallback: 'index.html',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/three')) {
              return 'vendor-three';
            }
            if (id.includes('node_modules/@supabase')) {
              return 'vendor-supabase';
            }
            if (id.includes('node_modules/motion') || id.includes('node_modules/framer-motion')) {
              return 'vendor-motion';
            }
            if (id.includes('node_modules/jsqr') || id.includes('node_modules/qrcode')) {
              return 'vendor-qr';
            }
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
