import { defineConfig } from 'vite';

export default defineConfig({
  resolve: { conditions: ['development'] },
  server: {
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:3001', ws: true },
    },
  },
});
