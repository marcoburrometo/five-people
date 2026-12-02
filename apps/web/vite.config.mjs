import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const apiPort = Number(process.env.LIVE_API_PORT ?? '3001');
if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535) {
  throw new Error('LIVE_API_PORT must be a valid port');
}

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        live: resolve(import.meta.dirname, 'index.html'),
        replay: resolve(import.meta.dirname, 'replay/index.html'),
      },
    },
  },
  resolve: { conditions: ['development'] },
  server: {
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        ws: true,
      },
    },
  },
});
