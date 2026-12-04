#!/usr/bin/env node
/**
 * Local-only fixture server for Phase 0 browser spikes.
 *
 * Serves repo/.local-fixtures over HTTP so a browser tab can fetch the synthetic
 * 100 MB / 120 min recording without uploading it into the browser automation
 * channel. Read-only, localhost, no directory listing.
 *
 * Usage: node spikes/fixtures-server.mjs [--port 4174]
 */
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '.local-fixtures');
const portArgIndex = process.argv.indexOf('--port');
const port = Number(portArgIndex > -1 ? process.argv[portArgIndex + 1] : 4174);

const TYPES = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.json': 'application/json',
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end('method not allowed');
    return;
  }

  // Decode and confine to the fixture root.
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const filePath = normalize(join(root, relative));
  if (!filePath.startsWith(root + sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    res.writeHead(404).end('not found');
    return;
  }
  if (!stats.isFile()) {
    res.writeHead(403).end('forbidden');
    return;
  }

  const ext = filePath.slice(filePath.lastIndexOf('.'));
  res.writeHead(200, {
    'Content-Type': TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': String(stats.size),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  console.log(`${req.method} ${relative} -> ${stats.size} bytes`);
  createReadStream(filePath).pipe(res);
}).listen(port, '127.0.0.1', () => {
  console.log(`fixtures server: http://127.0.0.1:${port}/ (root: ${root})`);
});
