import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { APP_CSP, devCsp } from './electron/csp';

function devCspPlugin(): Plugin {
  return {
    name: 'dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(APP_CSP, devCsp());
    },
  };
}

export default defineConfig({
  plugins: [react(), devCspPlugin()],
  base: './',
  build: { outDir: 'dist' },
  server: { port: 5173, host: '127.0.0.1' },
  // pdfjs loads its worker with a file URL. Vite's runner intercepts that import and never finishes.
  ssr: { external: ['pdfjs-dist'] },
  test: {
    server: { deps: { external: ['pdfjs-dist'] } },
    // Packaging output holds a copy of the repo (scripts/tests included): never collect tests from it.
    exclude: ['**/node_modules/**', '**/.git/**', 'dist/**', 'dist-electron/**', 'release/**', '.builder-stage/**'],
  },
});
