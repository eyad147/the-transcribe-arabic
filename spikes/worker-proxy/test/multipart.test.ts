import { describe, expect, it } from 'vitest';
import {
  collect,
  createBoundary,
  createMultipartEnvelope,
  multipartExactLength,
  type FileField,
  type TextField,
} from '../src/multipart';

const fields: TextField[] = [
  { name: 'model', value: 'cohere-transcribe-arabic-07-2026' },
  { name: 'language', value: 'ar' },
];

const file: FileField = {
  name: 'file',
  filename: 'chunk-0001.mp3',
  contentType: 'audio/mpeg',
  size: 5,
};

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** Byte-level indexOf for Uint8Array (typed arrays lack indexOf in ES2022). */
function indexOfBytes(haystack: Uint8Array, needle: Uint8Array, from = 0): number {
  for (let i = from; i <= haystack.byteLength - needle.byteLength; i += 1) {
    let match = true;
    for (let j = 0; j < needle.byteLength; j += 1) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return i;
  }
  return -1;
}

describe('multipart envelope', () => {
  it('produces the exact RFC 7578 wire format with a matching boundary', async () => {
    const boundary = '----altformtest';
    const audio = new Uint8Array([1, 2, 3, 4, 5]);
    const envelope = createMultipartEnvelope({
      boundary,
      fields,
      file,
      fileStream: streamOf(audio),
    });

    expect(envelope.contentType).toBe(`multipart/form-data; boundary=${boundary}`);
    const body = await collect(envelope.body);
    expect(body.byteLength).toBe(envelope.exactLength);

    const raw = text(body);
    expect(raw.startsWith(`--${boundary}\r\n`)).toBe(true);
    expect(raw).toContain(
      `Content-Disposition: form-data; name="model"\r\n\r\ncohere-transcribe-arabic-07-2026\r\n`,
    );
    expect(raw).toContain(`Content-Disposition: form-data; name="language"\r\n\r\nar\r\n`);
    expect(raw).toContain(
      `Content-Disposition: form-data; name="file"; filename="chunk-0001.mp3"\r\nContent-Type: audio/mpeg\r\n\r\n`,
    );
    expect(raw.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true);

    // The audio bytes appear verbatim between the headers and the tail.
    const audioStart = indexOfBytes(body, audio);
    expect(audioStart).toBeGreaterThan(0);
    expect(text(body.slice(audioStart, audioStart + audio.byteLength))).toBe(
      text(audio),
    );
  });

  it('computes the same exact length without reading the file stream', async () => {
    const boundary = createBoundary();
    const audio = new Uint8Array(1024);
    const exact = multipartExactLength(boundary, fields, { ...file, size: audio.byteLength });
    const envelope = createMultipartEnvelope({
      boundary,
      fields,
      file: { ...file, size: audio.byteLength },
      fileStream: streamOf(audio),
    });
    await collect(envelope.body);
    expect(envelope.exactLength).toBe(exact);
  });

  it('creates unguessable, header-safe boundaries', () => {
    const boundaries = new Set(Array.from({ length: 100 }, () => createBoundary()));
    expect(boundaries.size).toBe(100);
    for (const boundary of boundaries) {
      expect(boundary).toMatch(/^----altform[0-9a-f]{32}$/);
    }
  });

  it('refuses header-injection attempts in field values and filenames', () => {
    expect(() =>
      createMultipartEnvelope({
        boundary: 'b',
        fields: [{ name: 'model', value: 'x\r\nInjected: 1' }],
        file,
        fileStream: streamOf(new Uint8Array([0])),
      }),
    ).toThrow(TypeError);

    expect(() =>
      createMultipartEnvelope({
        boundary: 'b',
        fields,
        file: { ...file, filename: 'x"\r\nInjected: 1' },
        fileStream: streamOf(new Uint8Array([0])),
      }),
    ).toThrow(TypeError);
  });

  it('streams multiple file chunks in order and closes after the tail', async () => {
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5, 6])];
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const boundary = '----altformchunks';
    const envelope = createMultipartEnvelope({
      boundary,
      fields,
      file: { ...file, size: 6 },
      fileStream: stream,
    });
    const body = await collect(envelope.body);
    const raw = body;
    const expected = new Uint8Array([1, 2, 3, 4, 5, 6]);
    expect(indexOfBytes(body, expected)).toBeGreaterThan(0);
    expect(text(raw.slice(raw.length - boundary.length - 8))).toContain(`${boundary}--`);
  });
});
