import { defineConfig } from 'vite';

const apiPort = Number(process.env.LIVE_API_PORT ?? '3001');
if (!Number.isSafeInteger(apiPort) || apiPort < 1 || apiPort > 65535) {
  throw new Error('LIVE_API_PORT must be a valid port');
}

export default defineConfig({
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
