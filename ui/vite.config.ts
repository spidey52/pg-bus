import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The page is served by the pg-bus API under /ui/ (ui/dist). Dev: `npm run dev` here with the API on PG_BUS_API
// (default 127.0.0.1:4025, `bun run dev` in the repo root); /v1 is proxied to it.
// (declared here: the page has no Node types, and the Docker build sees only ui/)
declare const process: { env: Record<string, string | undefined> };
const target = process.env.PG_BUS_API ?? 'http://127.0.0.1:4025';

export default defineConfig({
  plugins: [react()],
  base: '/ui/',
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
  server: { proxy: { '/v1': { target, changeOrigin: false, ws: true } } },
});
