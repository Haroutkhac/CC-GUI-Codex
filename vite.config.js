import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: 'localhost',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3456',
      '/socket.io': {
        target: 'http://127.0.0.1:3456',
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
  },
});
