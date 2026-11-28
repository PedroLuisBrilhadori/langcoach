import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // o servidor do painel serve este diretório como estático
    outDir: '../plugins/langcoach/web-dist',
    emptyOutDir: true,
  },
  server: {
    port: 8767,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8766',
        changeOrigin: false,
      },
    },
  },
});
