import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * GitHub Pages serves the app from /<repo>/, so the production base path must
 * match. Override with VITE_BASE_PATH when the repository or deployment path
 * changes. Development stays at the origin root.
 */
export default defineConfig(({ mode }) => {
  const base =
    process.env.VITE_BASE_PATH?.trim() || (mode === 'production' ? '/the-transcribe-arabic/' : '/');
  return {
    base,
    plugins: [react()],
    worker: { format: 'es' },
    build: {
      target: 'es2022',
      sourcemap: false,
    },
  };
});
