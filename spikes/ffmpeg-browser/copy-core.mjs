/**
 * Copy the single-thread FFmpeg core into the static public directory so the
 * built site serves it under the Vite base path (GitHub Pages subpath).
 *
 * IMPORTANT: copy the ESM build, not the UMD build. @ffmpeg/ffmpeg 0.12 creates
 * its worker with `{ type: "module" }`, so `importScripts()` inside the worker
 * throws and the loader falls back to `await import(coreURL)`. The UMD file has
 * no default export, which produces the misleading
 * "failed to import ffmpeg-core.js" error. The ESM file exports the factory.
 */
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'node_modules', '@ffmpeg', 'core', 'dist', 'esm');
const target = join(here, 'public', 'ffmpeg-core');

mkdirSync(target, { recursive: true });
for (const file of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  copyFileSync(join(source, file), join(target, file));
  const { size } = statSync(join(target, file));
  console.log(`copied ${file} (${(size / 1_000_000).toFixed(1)} MB)`);
}
