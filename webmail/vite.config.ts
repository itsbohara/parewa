import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// Only what this file needs of Node, so the app's types stay free of it.
declare const process: { env: Record<string, string | undefined> };

const here = (path: string) => decodeURIComponent(new URL(path, import.meta.url).pathname);

/** The built app may only talk to its own origin and loads nothing from anywhere else. */
const POLICY = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'";

const realServerPage: Plugin = {
  name: 'parewa-real-server-page',
  transformIndexHtml: (html, context) => ({
    html: html.replace('Prototype of the Parewa Mail webmail, with sample mail only', 'Parewa Mail webmail').replace('Parewa Mail prototype', 'Parewa Mail'),
    // The development server needs inline scripts, so the policy is for builds.
    tags: context.server ? [] : [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: POLICY }, injectTo: 'head-prepend' }],
  }),
};

export default defineConfig(({ mode, isPreview }) => {
  // Which mail backend goes in is always said out loud, and only one is ever bundled.
  const backend = mode === 'jmap' ? 'jmap' : mode === 'mock' || mode === 'test' || isPreview ? 'mock' : null;
  if (!backend) throw new Error(`Choose a mail backend with --mode mock or --mode jmap (got "${mode}").`);
  const stalwart = process.env.STALWART_PROXY || 'http://127.0.0.1:8080';
  return {
    // Relative asset URLs, so the build can be served from any path.
    base: './',
    plugins: [react(), ...(backend === 'jmap' ? [realServerPage] : [])],
    resolve: {
      alias: {
        '#mail-client': here(`./src/mail/${backend}/active.ts`),
        '#backend': here(`./src/backend/${backend}.tsx`),
      },
    },
    server:
      backend === 'jmap'
        ? {
            // Same origin as Stalwart, so no CORS is needed. In production Caddy does this.
            proxy: Object.fromEntries(['^/jmap/', '^/auth/', '^/api/', '^/login', '^/ui-', '^/logo', '^/branding', '^/\\.well-known/'].map((path) => [path, stalwart])),
          }
        : {},
    test: {
      environment: 'jsdom',
      setupFiles: './src/test/setup.ts',
      // These need a running Stalwart: `npm run test:stalwart`.
      exclude: ['**/node_modules/**', 'src/test/integration/**'],
      restoreMocks: true,
    },
  };
});
