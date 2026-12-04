import { defineConfig } from 'vite';

// Deliberately use a repository subpath, like GitHub Pages project sites do
// (https://user.github.io/repo/). If FFmpeg assets only work at "/", this build
// and the preview server will expose the bug.
export default defineConfig({
  base: '/alt-spike/',
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
});
