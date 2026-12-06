const encoder = new TextEncoder();

export interface MultipartFile {
  filename: string;
  contentType: string;
  data: ReadableStream<Uint8Array>;
}

export interface MultipartFileBuffer {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface MultipartInput<TFile> {
  boundary: string;
  /** Server-controlled text fields; emitted before the file part. */
  fields: Array<[string, string]>;
  file: TFile;
  fileFieldName?: string;
}

export function createBoundary(): string {
  const random = crypto.getRandomValues(new Uint8Array(12));
  let suffix = '';
  for (const byte of random) suffix += byte.toString(16).padStart(2, '0');
  return `----alt${suffix}`;
}

export function multipartContentType(boundary: string): string {
  return `multipart/form-data; boundary=${boundary}`;
}

function fieldPart(boundary: string, name: string, value: string): Uint8Array {
  return encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  );
}

function fileHeader(
  boundary: string,
  fieldName: string,
  filename: string,
  contentType: string,
): Uint8Array {
  return encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
}

function closingPart(boundary: string): Uint8Array {
  return encoder.encode(`\r\n--${boundary}--\r\n`);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/**
 * Streams the multipart envelope without buffering the audio. The provider
 * receives fields first (required by Cohere), then the file bytes, then the
 * closing delimiter. The boundary in the header always comes from the same
 * value used here.
 */
export function streamMultipartBody(
  input: MultipartInput<MultipartFile>,
): ReadableStream<Uint8Array> {
  const fieldName = input.fileFieldName ?? 'file';
  const head = concat(input.fields.map(([name, value]) => fieldPart(input.boundary, name, value)));
  const preamble = fileHeader(
    input.boundary,
    fieldName,
    input.file.filename,
    input.file.contentType,
  );
  const tail = closingPart(input.boundary);
  const source = input.file.data;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = source.getReader();
      try {
        controller.enqueue(head);
        controller.enqueue(preamble);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) controller.enqueue(value);
        }
        controller.enqueue(tail);
        controller.close();
      } catch (error) {
        controller.error(error);
        await reader.cancel(error).catch(() => undefined);
      }
    },
    cancel(reason) {
      return source.cancel(reason);
    },
  });
}

/**
 * Bounded fixed-length variant. Used only as a fallback for an upstream that
 * refuses an unknown-length body; the caller must already have enforced the
 * 24 MB cap while buffering.
 */
export function buildMultipartBody(input: MultipartInput<MultipartFileBuffer>): Uint8Array {
  const fieldName = input.fileFieldName ?? 'file';
  return concat([
    ...input.fields.map(([name, value]) => fieldPart(input.boundary, name, value)),
    fileHeader(input.boundary, fieldName, input.file.filename, input.file.contentType),
    input.file.bytes,
    closingPart(input.boundary),
  ]);
}

export class ByteLimitExceededError extends Error {
  constructor(readonly limit: number) {
    super(`Audio body exceeded ${limit} bytes`);
    this.name = 'ByteLimitExceededError';
  }
}

export interface ByteCounter {
  stream: ReadableStream<Uint8Array>;
  /** Bytes observed so far (updated synchronously as chunks pass through). */
  total(): number;
  exceeded(): boolean;
}

/** Passes bytes through while enforcing a hard cap. */
export function limitBytes(source: ReadableStream<Uint8Array>, maxBytes: number): ByteCounter {
  let total = 0;
  let overflow = false;
  const stream = source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          overflow = true;
          controller.error(new ByteLimitExceededError(maxBytes));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  return { stream, total: () => total, exceeded: () => overflow };
}

/** Reads a stream into memory, refusing to exceed the cap. */
export async function readBoundedBytes(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = source.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) throw new ByteLimitExceededError(maxBytes);
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return concat(chunks);
}
