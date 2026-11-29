import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist' },
  server: { port: 5173, host: '127.0.0.1' },
  // pdfjs loads its worker with a file URL. Vite's runner intercepts that import and never finishes.
  ssr: { external: ['pdfjs-dist'] },
  test: {
    server: { deps: { external: ['pdfjs-dist'] } },
  },
});
