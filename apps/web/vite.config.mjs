import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import { publicLegalMarkup } from '../../scripts/public-legal.mjs';

const apiPort = Number(process.env.LIVE_API_PORT ?? '3001');
if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535) {
  throw new Error('LIVE_API_PORT must be a valid port');
}

function httpsOrigin(value, name) {
  if (!value || value !== value.trim())
    throw new Error(`${name} must be an HTTPS origin`);
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error(`${name} must be an HTTPS origin`);
  return url.origin;
}

export function remoteProxy(apiOrigin, webOrigin) {
  const target = httpsOrigin(apiOrigin, 'LIVE_REMOTE_API_ORIGIN');
  const upstreamOrigin = httpsOrigin(webOrigin, 'LIVE_REMOTE_WEB_ORIGIN');
  return {
    target,
    changeOrigin: true,
    ws: true,
    headers: { origin: upstreamOrigin },
    bypass(request) {
      const origin = request.headers.origin;
      const upgrade = request.headers.upgrade?.toLowerCase() === 'websocket';
      const fetchSite = request.headers['sec-fetch-site'];
      if (
        (origin && origin !== 'http://127.0.0.1:5173') ||
        (upgrade && origin !== 'http://127.0.0.1:5173') ||
        (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')
      )
        return false;
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [
    {
      name: 'public-legal-contact',
      transformIndexHtml(html, context) {
        if (!context.filename.endsWith('/legal/index.html')) return html;
        const configured =
          process.env.PUBLIC_LEGAL_OPERATOR_NAME !== undefined ||
          process.env.PUBLIC_LEGAL_CONTACT_EMAIL !== undefined;
        const contact = configured
          ? publicLegalMarkup(process.env)
          : '<p role="alert"><strong>Operator contact information is not configured.</strong> The operator must publish a support and privacy contact before opening purchases.</p>';
        return html.replace('<!-- public-legal-contact -->', contact);
      },
    },
  ],
  build: {
    rollupOptions: {
      input: {
        live: resolve(import.meta.dirname, 'index.html'),
        replay: resolve(import.meta.dirname, 'replay/index.html'),
        replays: resolve(import.meta.dirname, 'replays/index.html'),
        about: resolve(import.meta.dirname, 'about/index.html'),
        legal: resolve(import.meta.dirname, 'legal/index.html'),
      },
    },
  },
  resolve: { conditions: ['development'] },
  server: {
    strictPort: true,
    ...(command === 'serve' && process.env.VITE_LIVE_DEV_PROXY === 'true'
      ? { host: '127.0.0.1', port: 5173 }
      : {}),
    proxy: {
      '/api':
        command === 'serve' && process.env.VITE_LIVE_DEV_PROXY === 'true'
          ? remoteProxy(
              process.env.LIVE_REMOTE_API_ORIGIN,
              process.env.LIVE_REMOTE_WEB_ORIGIN,
            )
          : { target: `http://127.0.0.1:${apiPort}`, ws: true },
    },
  },
}));
