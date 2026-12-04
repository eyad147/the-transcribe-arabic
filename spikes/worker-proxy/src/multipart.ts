/**
 * Streaming multipart/form-data envelope.
 *
 * The audio bytes are never buffered: a head chunk, the file stream and a tail
 * chunk are concatenated in a ReadableStream. The exact byte length is computed
 * up front so the caller can optionally use a `FixedLengthStream` (and therefore
 * give the upstream a Content-Length) without guessing.
 */

const encoder = new TextEncoder();

export const CRLF = '\r\n';

export interface TextField {
  readonly name: string;
  readonly value: string;
}

export interface FileField {
  readonly name: string;
  readonly filename: string;
  readonly contentType: string;
  /** Exact number of audio bytes that will be streamed. */
  readonly size: number;
}

export interface MultipartEnvelope {
  readonly boundary: string;
  readonly contentType: string;
  readonly body: ReadableStream<Uint8Array>;
  /** Exact body length in bytes: head + file + tail. */
  readonly exactLength: number;
}

/** Boundary-safe random token: no quotes, semicolons, CR or LF. */
export function createBoundary(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `----altform${hex}`;
}

/** Header-value allowlist: visible text that cannot inject CR/LF or quote sequences. */
const SAFE_TOKEN = /^[-A-Za-z0-9.\/:_]{1,128}$/;

function assertSafeToken(label: string, value: string): string {
  // Fixed server-side constants only; this guards against future mistakes.
  if (!SAFE_TOKEN.test(value)) {
    throw new TypeError(`unsafe ${label}`);
  }
  return value;
}

function encodeHead(boundary: string, fields: readonly TextField[], file: FileField): Uint8Array {
  let head = '';
  for (const field of fields) {
    head += `--${boundary}${CRLF}`;
    head += `Content-Disposition: form-data; name="${assertSafeToken('field name', field.name)}"${CRLF}${CRLF}`;
    head += `${assertSafeToken('field value', field.value)}${CRLF}`;
  }
  head += `--${boundary}${CRLF}`;
  head += `Content-Disposition: form-data; name="${assertSafeToken('file field', file.name)}"; `;
  head += `filename="${assertSafeToken('filename', file.filename)}"${CRLF}`;
  head += `Content-Type: ${assertSafeToken('content type', file.contentType)}${CRLF}${CRLF}`;
  return encoder.encode(head);
}
function encodeTail(boundary: string): Uint8Array {
  return encoder.encode(`${CRLF}--${boundary}--${CRLF}`);
}

export function createMultipartEnvelope(options: {
  fields: readonly TextField[];
  file: FileField;
  fileStream: ReadableStream<Uint8Array>;
  boundary?: string;
}): MultipartEnvelope {  const boundary = options.boundary ?? createBoundary();
  const head = encodeHead(boundary, options.fields, options.file);
  const tail = encodeTail(boundary);
  const exactLength = head.byteLength + options.file.size + tail.byteLength;

  const reader = options.fileStream.getReader();
  let stage: 'file' | 'tail' | 'done' = 'file';

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(head);
    },
    async pull(controller) {
      if (stage === 'done') return;
      const { done, value } = await reader.read();
      if (done) {
        stage = 'done';
        controller.enqueue(tail);
        controller.close();
        return;
      }
      if (value.byteLength > 0) controller.enqueue(value);
    },
    async cancel(reason) {
      stage = 'done';
      await reader.cancel(reason);
    },
  });

  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body,
    exactLength,
  };
}

/**
 * A pass-through stream that fails unless exactly `expectedLength` bytes flow
 * through it. Used in fixed mode so the upstream receives a real
 * Content-Length that matches the body byte-for-byte.
 */
export class FixedLengthStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;

  constructor(expectedLength: number) {
    let bytes = 0;
    const stream = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > expectedLength) {
          controller.error(
            new Error(`fixed-length stream overflow: ${bytes} > ${expectedLength}`),
          );
          return;
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (bytes !== expectedLength) {
          controller.error(
            new Error(`fixed-length stream shortfall: ${bytes} !== ${expectedLength}`),
          );
        }
      },
    });
    this.readable = stream.readable;
    this.writable = stream.writable;
  }
}

/** Exact body length for a known file size, without creating a stream. */
export function multipartExactLength(
  boundary: string,
  fields: readonly TextField[],
  file: FileField,
): number {
  return encodeHead(boundary, fields, file).byteLength + file.size + encodeTail(boundary).byteLength;
}

/**
 * Build the complete multipart body as one fixed-length value (head + audio +
 * tail). Used by the fixed-length spike path: a fixed-length body source makes
 * the runtime set `Content-Length` on the outgoing request, which is what the
 * fixed-length strategy requires.
 */
export function multipartBytes(
  boundary: string,
  fields: readonly TextField[],
  file: FileField,
  audio: Uint8Array,
): Uint8Array {
  const head = encodeHead(boundary, fields, file);
  const tail = encodeTail(boundary);
  const out = new Uint8Array(head.byteLength + audio.byteLength + tail.byteLength);
  out.set(head, 0);
  out.set(audio, head.byteLength);
  out.set(tail, head.byteLength + audio.byteLength);
  return out;
}

/** Test helper: collect a stream into a single Uint8Array. */
export async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
