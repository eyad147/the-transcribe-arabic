import { describe, expect, it } from 'vitest';
import {
  ByteLimitExceededError,
  buildMultipartBody,
  createBoundary,
  limitBytes,
  multipartContentType,
  readBoundedBytes,
  streamMultipartBody,
} from './multipart';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytes(source: Uint8Array | string): Uint8Array {
  return typeof source === 'string' ? encoder.encode(source) : source;
}

function toStream(data: Uint8Array, chunkSize = 3): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= data.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(data.slice(offset, offset + chunkSize));
      offset += chunkSize;
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const AUDIO = bytes('ID3\u0000\u0001\u0002audio-payload-with-binary-\u00ff\u00fe');

describe('multipart builder', () => {
  it('creates a boundary that is safe in a header', () => {
    const boundary = createBoundary();
    expect(boundary).toMatch(/^----alt[0-9a-f]{24}$/);
    expect(multipartContentType(boundary)).toBe(`multipart/form-data; boundary=${boundary}`);
  });

  it('emits fields before the file part', async () => {
    const boundary = createBoundary();
    const body = await collect(
      streamMultipartBody({
        boundary,
        fields: [
          ['model', 'test-model'],
          ['language', 'ar'],
        ],
        file: { filename: 'chunk.mp3', contentType: 'audio/mpeg', data: toStream(AUDIO) },
      }),
    );
    const text = decoder.decode(body);
    const modelIndex = text.indexOf('name="model"');
    const languageIndex = text.indexOf('name="language"');
    const fileIndex = text.indexOf('name="file"');
    expect(modelIndex).toBeGreaterThan(-1);
    expect(modelIndex).toBeLessThan(languageIndex);
    expect(languageIndex).toBeLessThan(fileIndex);
    expect(text).toContain('filename="chunk.mp3"');
    expect(text).toContain('Content-Type: audio/mpeg');
    expect(text.endsWith(`--${boundary}--\r\n`)).toBe(true);
  });

  it('produces identical bytes in streamed and fixed modes', async () => {
    const boundary = '----altunit-test-boundary';
    const fields: Array<[string, string]> = [
      ['model', 'm'],
      ['language', 'ar'],
    ];
    const streamed = await collect(
      streamMultipartBody({
        boundary,
        fields,
        file: { filename: 'a.mp3', contentType: 'audio/mpeg', data: toStream(AUDIO, 1) },
      }),
    );
    const fixed = buildMultipartBody({
      boundary,
      fields,
      file: { filename: 'a.mp3', contentType: 'audio/mpeg', bytes: AUDIO },
    });
    expect(Array.from(streamed)).toEqual(Array.from(fixed));
  });

  it('keeps binary audio intact between the delimiters', async () => {
    const boundary = '----altbinary';
    const streamed = await collect(
      streamMultipartBody({
        boundary,
        fields: [],
        file: { filename: 'a.mp3', contentType: 'audio/mpeg', data: toStream(AUDIO, 2) },
      }),
    );
    const start = decoder.decode(streamed).indexOf('\r\n\r\n') + 4;
    expect(Array.from(streamed.slice(start, start + AUDIO.byteLength))).toEqual(Array.from(AUDIO));
  });
});

describe('byte limits', () => {
  it('passes data under the cap', async () => {
    const counter = limitBytes(toStream(AUDIO), AUDIO.byteLength);
    const out = await collect(counter.stream);
    expect(out.byteLength).toBe(AUDIO.byteLength);
    expect(counter.exceeded()).toBe(false);
  });

  it('errors once the cap is crossed', async () => {
    const counter = limitBytes(toStream(AUDIO), 4);
    await expect(collect(counter.stream)).rejects.toBeInstanceOf(ByteLimitExceededError);
    expect(counter.exceeded()).toBe(true);
  });

  it('bounds in-memory reads', async () => {
    await expect(readBoundedBytes(toStream(AUDIO), 4)).rejects.toBeInstanceOf(
      ByteLimitExceededError,
    );
    const ok = await readBoundedBytes(toStream(AUDIO), AUDIO.byteLength);
    expect(Array.from(ok)).toEqual(Array.from(AUDIO));
  });
});
