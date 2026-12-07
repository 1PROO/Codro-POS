import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const port = Number(process.env['VITE_PORT'] ?? 5173);
const apiTarget = process.env['VITE_API_TARGET'] ?? 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react()],
  server: {
    host: 'localhost',
    port: Number.isInteger(port) && port > 0 ? port : 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
});
