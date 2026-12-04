#!/usr/bin/env node
/**
 * Phase 0 integration test for the worker-proxy spike.
 *
 * Spawns mock-upstream.mjs (127.0.0.1:4175) and `npx wrangler dev`
 * (127.0.0.1:8787), then runs transport scenarios against the Worker via
 * plain fetch/http assertions. No node:test, no real provider, no secrets.
 *
 * Usage: node integration.mjs   (from spikes/worker-proxy)
 *
 * Exit code: 0 if every scenario passes, 1 otherwise.
 */
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { request as httpRequest } from 'node:http';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MOCK_PORT = 4175;
const WORKER_PORT = 8787;
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;
const WORKER_URL = `http://127.0.0.1:${WORKER_PORT}`;
const TOKEN = 'spike-dev-token';

let passes = 0;
let failures = 0;
const results = [];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function t(cond, expected, observed) {
  if (!cond) {
    const err = new Error(`Expected ${expected}, observed ${observed}`);
    err.expected = String(expected);
    err.observed = String(observed);
    throw err;
  }
}

function arraysEqual(a, b) {
  if (a === null || b === null) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

async function waitFor(url, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.status === 200) return await res.text();
    } catch (error) {
      lastError = error;
    }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${label} (${lastError?.message ?? 'no response'})`);
}

async function startMock() {
  const proc = spawn(process.execPath, [join(ROOT, 'mock-upstream.mjs'), '--port', String(MOCK_PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const rl = createInterface({ input: proc.stdout });
  rl.on('line', (line) => console.log(`[mock] ${line}`));
  proc.stderr.on('data', (d) => console.log(`[mock:err] ${d.toString('utf8').trim()}`));
  await waitFor(`${MOCK_URL}/__ping`, 30_000, 'mock-upstream /__ping');
  return { proc };
}

async function startWrangler() {
  const proc = spawn(
    `npx wrangler dev --port ${WORKER_PORT} --ip 127.0.0.1 --var COHERE_API_KEY:spike-test-key --var GROQ_API_KEY:spike-test-key`,
    {
      shell: true,
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    },
  );
  const captured = { out: '' };
  proc.stdout.on('data', (d) => (captured.out += d.toString('utf8')));
  proc.stderr.on('data', (d) => (captured.out += d.toString('utf8')));
  await waitFor(`${WORKER_URL}/api/health`, 120_000, 'wrangler dev /api/health');
  console.log(`[wrangler] startup log:\n${captured.out}`);
  return { proc, out: captured };
}

async function killProc(proc, label) {
  try {
    proc.kill();
  } catch {
    /* ignore */
  }
  await sleep(500);
  if (proc.exitCode === null) {
    try {
      await new Promise((resolve) => {
        const killer = spawn('taskkill', ['/T', '/F', '/PID', String(proc.pid)], {
          stdio: 'ignore',
        });
        killer.on('close', resolve);
        killer.on('error', resolve);
      });
    } catch {
      /* ignore */
    }
  }
}

async function fetchJson(url, init = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(180_000), ...init });
  let body;
  try {
    body = await res.json();
  } catch {
    body = await res.text();
  }
  return { res, body };
}

/**
 * Raw HTTP request via node:http (fetch forbids setting `origin`, and a raw
 * socket lets us send a Content-Length that the body stream won't satisfy).
 */
function rawHttp({ path, headers, bodyBytes }) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: WORKER_PORT });
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      socket.destroy();
      reject(new Error('raw http request timed out'));
    }, 60_000);
    const chunks = [];
    socket.on('connect', () => {
      let request = `${Object.entries(headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n')}\r\n\r\n`;
      socket.write(request);
      if (bodyBytes) socket.write(bodyBytes);
      socket.end();
    });
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    socket.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

function parseRawHttp(text) {
  const separator = text.indexOf('\r\n\r\n');
  const head = separator === -1 ? text : text.slice(0, separator);
  const body = separator === -1 ? '' : text.slice(separator + 4);
  const statusLine = head.split('\r\n')[0];
  const status = Number(/\d{3}/.exec(statusLine)?.[0] ?? null);
  return { status, body };
}

function httpPost(path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: WORKER_PORT, path, method: 'POST', headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(Buffer.from(body));
  });
}

async function scenario(name, fn) {
  try {
    await fn();
    passes += 1;
    console.log(`PASS ${name}`);
    results.push({ name, pass: true });
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${name}: ${error.message}`);
    results.push({ name, pass: false, error: error.message });
  }
}

// Deterministic synthetic audio: 5 MB with a known first/last 8 bytes.
const PAYLOAD_SIZE = 5_000_000;
const PAYLOAD = new Uint8Array(PAYLOAD_SIZE);
for (let i = 0; i < PAYLOAD_SIZE; i += 1) PAYLOAD[i] = (i * 7 + 3) & 0xff;
const FIRST8 = Array.from(PAYLOAD.subarray(0, 8));
const LAST8 = Array.from(PAYLOAD.subarray(PAYLOAD_SIZE - 8));
const BIG_SIZE = 24_500_000;

let nextIdem = 0;
function idem() {
  return `idem.${nextIdem += 1}`;
}

function authHeaders(extra = {}) {
  return {
    authorization: `Bearer ${TOKEN}`,
    'content-type': 'audio/mpeg',
    'x-job-id': 'job.integration',
    'x-chunk-id': 'chunk-0001',
    'x-idempotency-key': idem(),
    ...extra,
  };
}

async function main() {
  let mockProc;
  let wranglerProc;
  try {
    mockProc = await startMock();
    console.log(`mock-upstream: http://127.0.0.1:${MOCK_PORT}/ (pid ${mockProc.proc.pid})`);

    wranglerProc = await startWrangler();
    console.log(`wrangler dev: http://127.0.0.1:${WORKER_PORT}/ (pid ${wranglerProc.proc.pid})`);

    // 1. Health
    await scenario('GET /api/health -> 200 {ok:true}', async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/health`);
      t(res.status === 200, '200', res.status);
      t(body && body.ok === true, '{ok:true}', JSON.stringify(body));
    });

    // 2. Cohere stream mode, 5 MB.
    await scenario('POST /api/transcribe/cohere (stream, 5 MB)', async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere`, {
        method: 'POST',
        headers: authHeaders({
          'x-audio-filename': 'chunk-0001.mp3',
          'x-idempotency-key': idem(),
        }),
        body: PAYLOAD,
      });
      t(res.status === 200, '200', res.status);
      console.log('SC2_BODY', JSON.stringify(body));
      const asText = JSON.stringify(body);
      t(asText.includes('5000000'), 'response text contains byte size 5000000', asText.slice(0, 300));
      t(body.mock?.transport?.chunked === true, 'mock.transport.chunked === true', body.mock?.transport?.chunked);
      t(body.mock?.transport?.contentLength === null, 'mock.transport.contentLength === null', body.mock?.transport?.contentLength);
      t(body.mock?.multipart?.fieldValues?.model === 'cohere-transcribe-arabic-07-2026', 'model cohere-transcribe-arabic-07-2026', body.mock?.multipart?.fieldValues?.model);
      t(body.mock?.multipart?.fieldValues?.language === 'ar', 'language ar', body.mock?.multipart?.fieldValues?.language);
      t(body.mock?.multipart?.file?.size === PAYLOAD_SIZE, 'file.size 5000000', body.mock?.multipart?.file?.size);
      t(body.mock?.multipart?.file?.filename === 'chunk-0001.mp3', 'filename chunk-0001.mp3', body.mock?.multipart?.file?.filename);
      t(arraysEqual(body.mock?.multipart?.file?.firstBytes, FIRST8), 'first 8 bytes match', JSON.stringify(body.mock?.multipart?.file?.firstBytes));
      t(arraysEqual(body.mock?.multipart?.file?.lastBytes, LAST8), 'last 8 bytes match', JSON.stringify(body.mock?.multipart?.file?.lastBytes));
      t(body.mock?.multipart?.sawClosing === true, 'sawClosing true', body.mock?.multipart?.sawClosing);
      t(body.meta?.requestBytes === PAYLOAD_SIZE, 'meta.requestBytes 5000000', body.meta?.requestBytes);
      t(body.meta?.upstreamContentLength === null, 'meta.upstreamContentLength null (stream mode)', body.meta?.upstreamContentLength);
    });

    // 3. Same request, mode=fixed.
    await scenario('POST /api/transcribe/cohere?mode=fixed (5 MB)', async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere?mode=fixed`, {
        method: 'POST',
        headers: authHeaders({
          'x-audio-filename': 'chunk-0001.mp3',
          'x-idempotency-key': idem(),
        }),
        body: PAYLOAD,
      });
      t(res.status === 200, '200', res.status);
      const transport = body.mock?.transport ?? {};
      t(typeof transport.contentLength === 'number' && Number.isFinite(transport.contentLength), 'mock.transport.contentLength is a number', transport.contentLength);
      t(transport.contentLength === transport.bodyBytes, 'contentLength === bodyBytes', `${transport.contentLength} vs ${transport.bodyBytes}`);
      t(transport.chunked === false, 'mock.transport.chunked === false', transport.chunked);
      t(arraysEqual(body.mock?.multipart?.file?.firstBytes, FIRST8), 'first 8 bytes match', JSON.stringify(body.mock?.multipart?.file?.firstBytes));
      t(arraysEqual(body.mock?.multipart?.file?.lastBytes, LAST8), 'last 8 bytes match', JSON.stringify(body.mock?.multipart?.file?.lastBytes));
      t(body.mock?.multipart?.sawClosing === true, 'sawClosing true', body.mock?.multipart?.sawClosing);
      t(typeof body.meta?.upstreamContentLength === 'number', 'meta.upstreamContentLength is a number', body.meta?.upstreamContentLength);
    });

    // 4. Groq mode=fixed with body shorter than declared Content-Length.
    let scenario4Status = null;
    let scenario4Code = null;
    let scenario4Note = '';
    await scenario('POST /api/transcribe/groq?mode=fixed body shorter than Content-Length -> non-200', async () => {
      const short = new Uint8Array(1000);
      for (let i = 0; i < 1000; i += 1) short[i] = (i * 3 + 1) & 0xff;
      const stream = new ReadableStream({ start(c) { c.enqueue(short); c.close(); } });
      try {
        const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/groq?mode=fixed`, {
          method: 'POST',
          headers: {
            ...authHeaders({ 'x-idempotency-key': idem() }),
            'content-length': '5000',
          },
          body: stream,
          duplex: 'half',
        });
        scenario4Status = res.status;
        scenario4Code = body?.error?.code ?? null;
        t(res.status !== 200, 'non-200 status', res.status);
        return;
      } catch (error) {
        scenario4Note = `fetch refused: ${error.message}; falling back to raw socket`;
      }

      // Fallback: raw socket with Content-Length: 5000 but only 1000 body bytes.
      const raw = await rawHttp({
        path: '/api/transcribe/groq?mode=fixed',
        headers: {
          Host: `127.0.0.1:${WORKER_PORT}`,
          Authorization: `Bearer ${TOKEN}`,
          'Content-Type': 'audio/mpeg',
          'Content-Length': '5000',
          'X-Job-Id': 'job.short',
          'X-Chunk-Id': 'chunk-0004',
          'X-Idempotency-Key': idem(),
          Connection: 'close',
        },
        bodyBytes: short,
      });
      const parsed = parseRawHttp(raw);
      scenario4Status = parsed.status;
      let code;
      try { code = JSON.parse(parsed.body)?.error?.code ?? null; } catch { code = null; }
      scenario4Code = code;
      t(parsed.status !== 200, 'non-200 status', parsed.status);
    });
    console.log(`      scenario 4 observed: status=${scenario4Status} code=${scenario4Code} ${scenario4Note}`);

    // 5. 24,500,000-byte body with correct Content-Length -> 413.
    await scenario('POST 24,500,000-byte body -> 413 audio_too_large', async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere`, {
        method: 'POST',
        headers: authHeaders({ 'x-idempotency-key': idem() }),
        body: Buffer.alloc(BIG_SIZE),
      });
      t(res.status === 413, '413', res.status);
      t(body?.error?.code === 'audio_too_large', 'error code audio_too_large', body?.error?.code ?? JSON.stringify(body).slice(0, 200));
    });

    // 6. No authorization header -> 401.
    await scenario('POST without auth -> 401 unauthorized', async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere`, {
        method: 'POST',
        headers: { 'content-type': 'audio/mpeg' },
        body: new Uint8Array([1, 2, 3]),
      });
      t(res.status === 401, '401', res.status);
      t(body?.error?.code === 'unauthorized', 'error code unauthorized', body?.error?.code);
    });

    // 7. Disallowed Origin -> 403 origin_not_allowed (node:http, since fetch forbids `origin`).
    await scenario(`POST Origin: https://evil.example -> 403 origin_not_allowed`, async () => {
      const { status, body } = await httpPost(
        '/api/transcribe/cohere',
        {
          Host: `127.0.0.1:${WORKER_PORT}`,
          Authorization: `Bearer ${TOKEN}`,
          'Content-Type': 'audio/mpeg',
          'Content-Length': '3',
          Origin: 'https://evil.example',
          'X-Job-Id': 'job.evil',
          'X-Chunk-Id': 'chunk-0007',
          'X-Idempotency-Key': idem(),
        },
        new Uint8Array([1, 2, 3]),
      );
      let code;
      try { code = JSON.parse(body)?.error?.code ?? null; } catch { code = null; }
      t(status === 403, '403', status);
      t(code === 'origin_not_allowed', 'error code origin_not_allowed', code);
    });

    // 8. Content-Type text/plain -> 415 unsupported_media_type.
    await scenario(`POST Content-Type: text/plain -> 415 unsupported_media_type`, async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'text/plain', 'x-idempotency-key': idem() }),
      });
      t(res.status === 415, '415', res.status);
      t(body?.error?.code === 'unsupported_media_type', 'error code unsupported_media_type', body?.error?.code);
    });

    // 9. X-Job-Id path traversal -> 400 invalid_job_id.
    await scenario(`POST X-Job-Id: ../../etc/passwd -> 400 invalid_job_id`, async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere`, {
        method: 'POST',
        headers: authHeaders({ 'x-job-id': '../../etc/passwd', 'x-idempotency-key': idem() }),
        body: new Uint8Array([1, 2, 3]),
      });
      t(res.status === 400, '400', res.status);
      t(body?.error?.code === 'invalid_job_id', 'error code invalid_job_id', body?.error?.code);
    });

    // 10. Filename traversal -> 200, sanitized filename.
    await scenario(`POST filename '../../../x y/..\\..\\evil name.mp3' -> 200 sanitized`, async () => {
      const { res, body } = await fetchJson(`${WORKER_URL}/api/transcribe/cohere`, {
        method: 'POST',
        headers: authHeaders({
          'x-audio-filename': '../../../x y/..\\..\\evil name.mp3',
          'x-idempotency-key': idem(),
        }),
        body: new Uint8Array([1, 2, 3]),
      });
      t(res.status === 200, '200', res.status);
      const filename = body.mock?.multipart?.file?.filename ?? null;
      t(filename === 'evil_name.mp3', 'filename evil_name.mp3', filename);
      t(filename !== null && !filename.includes('/') && !filename.includes('\\') && !filename.includes(' '), 'no slashes/backslash/spaces', filename);
    });
  } finally {
    if (wranglerProc) await killProc(wranglerProc.proc, 'wrangler');
    if (mockProc) await killProc(mockProc.proc, 'mock-upstream');
  }

  console.log(`\nResults: ${passes} passed, ${failures} failed`);
  for (const result of results) {
    console.log(`  ${result.pass ? 'PASS' : 'FAIL'} ${result.name}${result.pass ? '' : ' - ' + result.error}`);
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('FATAL', error);
  process.exit(1);
});
