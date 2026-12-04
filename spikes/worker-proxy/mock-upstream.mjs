#!/usr/bin/env node
/**
 * Local mock transcription upstream for the Phase 0 Worker proxy spike.
 *
 * It behaves like the parts of Cohere/Groq we care about:
 *  - accepts a multipart POST with a `file`, `model` and `language` field
 *  - parses the multipart body using the boundary from Content-Type
 *  - reports exactly what the Worker sent (Content-Length present? chunked?)
 *
 * The report is returned in the JSON response so an integration test can assert
 * on transport-level facts without a real provider account.
 *
 * Synthetic bytes only. No secrets, no network egress.
 *
 * Usage: node mock-upstream.mjs [--port 4175]
 */
import { createServer } from 'node:http';

const portArgIndex = process.argv.indexOf('--port');
const port = Number(portArgIndex > -1 ? process.argv[portArgIndex + 1] : 4175);
const MAX_BODY = 40_000_000;

function parseMultipart(body, boundary) {
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];
  let cursor = 0;
  let sawClosing = false;

  for (;;) {
    const start = body.indexOf(delimiter, cursor);
    if (start === -1) break;
    let after = start + delimiter.length;
    if (body.subarray(after, after + 2).toString() === '--') {
      sawClosing = true;
      break;
    }
    if (body.subarray(after, after + 2).toString() !== '\r\n') break;
    after += 2;

    const headerEnd = body.indexOf('\r\n\r\n', after);
    if (headerEnd === -1) break;
    const headerText = body.subarray(after, headerEnd).toString('utf8');
    const nextDelimiter = body.indexOf(Buffer.from(`\r\n--${boundary}`), headerEnd + 4);
    if (nextDelimiter === -1) break;
    const value = body.subarray(headerEnd + 4, nextDelimiter);

    const name = /name="([^"]*)"/.exec(headerText)?.[1] ?? null;
    const filename = /filename="([^"]*)"/.exec(headerText)?.[1] ?? null;
    const contentType = /Content-Type:\s*([^\r\n]+)/i.exec(headerText)?.[1] ?? null;
    parts.push({
      name,
      filename,
      contentType,
      size: value.length,
      text: filename === null ? value.toString('utf8') : null,
      firstBytes: filename === null ? null : [...value.subarray(0, 8)],
      lastBytes: filename === null ? null : [...value.subarray(Math.max(0, value.length - 8))],
    });
    cursor = nextDelimiter + 2;
  }

  return { parts, sawClosing };
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    request.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY) {
        reject(new Error('mock upstream body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks, total)));
    request.on('error', reject);
  });
}

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/__ping') {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    return;
  }

  if (request.method !== 'POST') {
    response.writeHead(405).end('method not allowed');
    return;
  }

  const contentType = request.headers['content-type'] ?? '';
  const boundary = /boundary=([^;]+)/i.exec(contentType)?.[1] ?? null;
  const contentLengthRaw = request.headers['content-length'] ?? null;
  // Node exposes headers as strings; coerce content-length to a number so the
  // transport report can be compared numerically.
  let contentLength = null;
  if (contentLengthRaw !== null) {
    const raw = Array.isArray(contentLengthRaw) ? String(contentLengthRaw[0]) : String(contentLengthRaw);
    const parsed = Number(raw);
    contentLength = Number.isFinite(parsed) ? parsed : null;
  }
  const transferEncoding = request.headers['transfer-encoding'] ?? null;

  let body;
  try {
    body = await readBody(request);
  } catch (error) {
    response.writeHead(413, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: String(error) }));
    return;
  }

  const parsed = boundary ? parseMultipart(body, boundary) : { parts: [], sawClosing: false };
  const filePart = parsed.parts.find((part) => part.name === 'file') ?? null;

  const report = {
    ok: boundary !== null && filePart !== null && parsed.sawClosing,
    transport: {
      contentType,
      boundary,
      contentLength,
      transferEncoding,
      bodyBytes: body.length,
      chunked: contentLength === null && transferEncoding === 'chunked',
    },
    multipart: {
      sawClosing: parsed.sawClosing,
      partNames: parsed.parts.map((part) => part.name),
      file: filePart
        ? {
            filename: filePart.filename,
            contentType: filePart.contentType,
            size: filePart.size,
            firstBytes: filePart.firstBytes,
            lastBytes: filePart.lastBytes,
          }
        : null,
      fieldValues: Object.fromEntries(
        parsed.parts.filter((part) => part.filename === null).map((part) => [part.name, part.text]),
      ),
    },
    auth: request.headers.authorization ? 'present' : 'missing',
  };

  console.log(JSON.stringify({
    path: request.url,
    contentLength: contentLength ?? 'chunked',
    bodyBytes: body.length,
    ok: report.ok,
  }));

  if (!report.ok) {
    response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify(report));
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(
    JSON.stringify({ text: `mock transcript for ${filePart.size} bytes`, mock: report }),
  );
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock upstream: http://127.0.0.1:${port}/`);
});
