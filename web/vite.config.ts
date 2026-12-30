import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { dataFiles } from './server/data-files.ts';

// The web app: a static single-page app. `npm run dev` and `npm run preview` (from the top
// folder) also serve the files the pipeline wrote under `data/out/` at `/data/`: see
// `server/data-files.ts`. Every other path that is not a file gives the app's page, so
// `/nl/`, `/en/` and `/_design` open the app.
export default defineConfig({
  plugins: [react(), dataFiles()],
  build: {
    target: 'es2022',
    // The map library is by far the largest part. It is its own file, fetched right after the
    // shell (see `src/map/handle.ts`), so its size is expected here and measured by the e2e checks.
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}', 'server/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    testTimeout: 20_000,
  },
});
