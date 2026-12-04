import { FfmpegRunner } from './runner';

interface StepResult {
  name: string;
  ok: boolean;
  ms: number;
  peakJsHeapBytes?: number;
  bytes?: number;
  note?: string;
  error?: string;
  extra?: Record<string, unknown>;
}

interface ChromeMemoryInfo {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing element #${id}`);
  return el as T;
};

const logEl = $('log');
const statusEl = $('status');
const resultsEl = $('results');
const loadBtn = $<HTMLButtonElement>('load');
const functionalBtn = $<HTMLButtonElement>('functional');
const largeBtn = $<HTMLButtonElement>('large');
const fullCheckbox = $<HTMLInputElement>('full');

const results: StepResult[] = [];
let runner: FfmpegRunner | null = null;

// The fixture server address can be overridden with ?fixtures=http://host:port/
const fixtureBase = (() => {
  const value = new URLSearchParams(location.search).get('fixtures');
  const base = value ?? 'http://127.0.0.1:4174/';
  return base.endsWith('/') ? base : `${base}/`;
})();

function log(line: string): void {
  const text = logEl.textContent ?? '';
  const next = `${text}${line}\n`;
  logEl.textContent = next.length > 20_000 ? next.slice(-20_000) : next;
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(text: string, state: 'idle' | 'running' | 'done' | 'error'): void {
  statusEl.textContent = text;
  statusEl.dataset.state = state;
  (window as unknown as { spikeStatus?: { text: string; state: string } }).spikeStatus = { text, state };
}

function renderResults(): void {
  resultsEl.textContent = JSON.stringify(results, null, 2);
}

const mb = (bytes: number): string => `${(bytes / 1_000_000).toFixed(2)} MB`;

function memoryInfo(): ChromeMemoryInfo | undefined {
  return (performance as Performance & { memory?: ChromeMemoryInfo }).memory;
}

/** Sample usedJSHeapSize while a step runs. WASM linear memory is not included. */
function startHeapSampling(): () => number {
  let peak = memoryInfo()?.usedJSHeapSize ?? 0;
  const timer = window.setInterval(() => {
    const used = memoryInfo()?.usedJSHeapSize;
    if (used !== undefined && used > peak) peak = used;
  }, 200);
  return () => {
    window.clearInterval(timer);
    return peak;
  };
}

async function record<T>(
  name: string,
  fn: () => Promise<T>,
  extra?: (value: T) => Record<string, unknown>,
): Promise<T> {
  const started = performance.now();
  const stopSampling = startHeapSampling();
  try {
    const value = await fn();
    results.push({
      name,
      ok: true,
      ms: Math.round(performance.now() - started),
      peakJsHeapBytes: stopSampling(),
      ...(extra ? { extra: extra(value) } : {}),
    });
    renderResults();
    return value;
  } catch (error) {
    results.push({
      name,
      ok: false,
      ms: Math.round(performance.now() - started),
      peakJsHeapBytes: stopSampling(),
      error: error instanceof Error ? error.message : String(error),
    });
    renderResults();
    throw error;
  }
}

async function fetchBytes(url: string, label: string): Promise<Uint8Array> {
  log(`fetch ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`fetch ${url} failed: ${response.status}`);
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  log(`  ${label}: ${mb(bytes.byteLength)}`);
  return bytes;
}

function fnv1a(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) hash = Math.imul(hash ^ bytes[i]!, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

/**
 * Find the first 1 kHz beep onset in 16 kHz mono s16le PCM. Mirrors the native
 * benchmark detector so the two results are comparable.
 */
function beepOnsetSeconds(bytes: Uint8Array): number | null {
  const sampleCount = Math.floor(bytes.length / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const windowSize = 160; // 10 ms
  const quiet = 300;
  const loud = 1000;
  for (let start = 0; start + windowSize <= sampleCount; start += windowSize) {
    let peak = 0;
    for (let i = start; i < start + windowSize; i += 1) {
      const value = Math.abs(view.getInt16(i * 2, true));
      if (value > peak) peak = value;
    }
    if (peak > loud) {
      let i = start;
      while (i < start + windowSize && Math.abs(view.getInt16(i * 2, true)) <= quiet) i += 1;
      return i / 16000;
    }
  }
  return null;
}

async function ensureRunner(): Promise<FfmpegRunner> {
  if (runner?.loaded) return runner;
  runner = new FfmpegRunner();
  runner.setLogSink(log);
  await record('load-ffmpeg-core', () => runner!.load());
  log('FFmpeg single-thread core loaded');
  return runner;
}

const FORMATS = [
  { ext: 'mp3' },
  { ext: 'm4a' },
  { ext: 'wav' },
  { ext: 'flac' },
  { ext: 'ogg' },
  { ext: 'mp4' },
] as const;

/** 30-second fixtures, each 5 s slice, 16 kHz mono MP3. */
async function runFunctional(): Promise<void> {
  const ff = await ensureRunner();
  const summary: Array<Record<string, unknown>> = [];
  for (const { ext } of FORMATS) {
    const input = `functional-in.${ext}`;
    const output = `functional-out-${ext}.mp3`;
    const source = await record(`fetch-30s-${ext}`, () => fetchBytes(`${fixtureBase}format-sample.${ext}`, ext));
    try {
      await record(`write-${ext}`, () => ff.write(input, source));
      await record(
        `convert-${ext}`,
        () => ff.exec(['-ss', '5', '-i', input, '-t', '10', '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k', output]),
      );
      const out = await record(`read-${ext}`, () => ff.read(output), (data) => ({ bytes: data.byteLength }));
      summary.push({ ext, ok: out.byteLength > 0, bytes: out.byteLength });
      log(`  ${ext} -> ${out.byteLength} bytes`);
    } finally {
      await ff.remove(input);
      await ff.remove(output);
    }
  }
  log(`functional formats: ${JSON.stringify(summary)}`);
}

async function runLarge(): Promise<void> {
  const ff = await ensureRunner();

  const source = await record('fetch-120min-source', () =>
    fetchBytes(`${fixtureBase}lecture-120min.mp3`, 'source'),
  );

  await record('write-120min-source', () => ff.write('lecture.mp3', source));
  log(`source in MEMFS: ${mb(source.byteLength)}`);

  const chunkArgs = (start: number, duration: number, output: string): string[] => [
    '-ss', String(start), '-i', 'lecture.mp3', '-t', String(duration),
    '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k',
    output,
  ];

  let firstChunkHash = '';

  // Chunk 0: first chunk.
  await record('chunk-0-exec', () => ff.exec(chunkArgs(0, 900, 'chunk-0.mp3')));
  const chunk0 = await record('chunk-0-read', () => ff.read('chunk-0.mp3'), (d) => ({ bytes: d.byteLength }));
  firstChunkHash = fnv1a(chunk0);
  log(`chunk 0: ${mb(chunk0.byteLength)} hash ${firstChunkHash}`);
  await ff.remove('chunk-0.mp3');

  // Chunk 1: contains a beep at absolute 901.234 s -> 9.234 s inside the chunk.
  await record('chunk-1-exec', () => ff.exec(chunkArgs(892, 900, 'chunk-1.mp3')));
  const chunk1 = await record('chunk-1-read', () => ff.read('chunk-1.mp3'), (d) => ({ bytes: d.byteLength }));
  log(`chunk 1: ${mb(chunk1.byteLength)}`);

  // Decode while the MP3 still exists, then clean both temporary files up.
  await record('chunk-1-decode-pcm', () =>
    ff.exec(['-i', 'chunk-1.mp3', '-f', 's16le', '-ac', '1', '-ar', '16000', 'chunk-1.raw']),
  );
  const pcm = await record('chunk-1-read-pcm', () => ff.read('chunk-1.raw'), (d) => ({ bytes: d.byteLength }));
  const onset = beepOnsetSeconds(pcm);
  results.push({
    name: 'chunk-1-beep-onset',
    ok: onset !== null,
    ms: 0,
    extra: { measuredSec: onset, expectedSec: 9.234, errorMs: onset === null ? null : Math.round((onset - 9.234) * 1000 * 10) / 10 },
  });
  renderResults();
  log(`chunk 1 beep onset: ${onset ?? 'not found'} s (expected 9.234 s)`);
  await ff.remove('chunk-1.raw');
  await ff.remove('chunk-1.mp3');

  // Chunk 8: short final chunk (64 s), contains a beep at absolute 7199 s.
  await record('chunk-8-exec', () => ff.exec(chunkArgs(7136, 64, 'chunk-8.mp3')));
  const chunk8 = await record('chunk-8-read', () => ff.read('chunk-8.mp3'), (d) => ({ bytes: d.byteLength }));
  log(`chunk 8: ${mb(chunk8.byteLength)}`);
  await ff.remove('chunk-8.mp3');

  if (fullCheckbox.checked) {
    await record('full-120min-convert', () =>
      ff.exec(['-i', 'lecture.mp3', '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k', 'full.mp3']),
    );
    const full = await record('full-120min-read', () => ff.read('full.mp3'), (d) => ({ bytes: d.byteLength }));
    log(`full converted file: ${mb(full.byteLength)}`);
    await ff.remove('full.mp3');
  }

  // Prove the original source is still intact and usable after all the work.
  await record('chunk-0-reextract', () => ff.exec(chunkArgs(0, 900, 'chunk-0-again.mp3')));
  const again = await record('chunk-0-compare', () => ff.read('chunk-0-again.mp3'), (d) => ({ bytes: d.byteLength }));
  const sameHash = fnv1a(again) === firstChunkHash;
  results.push({ name: 'source-still-available', ok: sameHash, ms: 0, extra: { sameHash } });
  renderResults();
  log(`re-extracted chunk 0 hash match: ${sameHash}`);

  await ff.remove('chunk-0-again.mp3');
  await ff.remove('lecture.mp3');
}

function summarize(): Record<string, unknown> {
  const memory = memoryInfo();
  return {
    generatedAt: new Date().toISOString(),
    userAgent: navigator.userAgent,
    location: location.href,
    baseUrl: import.meta.env.BASE_URL,
    crossOriginIsolated: window.crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
    jsHeapLimitBytes: memory?.jsHeapSizeLimit ?? null,
    results,
  };
}

async function withUi(task: () => Promise<void>): Promise<void> {
  loadBtn.disabled = true;
  functionalBtn.disabled = true;
  largeBtn.disabled = true;
  setStatus('running', 'running');
  try {
    await task();
    setStatus('done', 'done');
    console.log(`SPIKE_RESULT ${JSON.stringify(summarize())}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`ERROR: ${message}`);
    setStatus(`error: ${message}`, 'error');
    console.error('SPIKE_ERROR', error);
  } finally {
    loadBtn.disabled = false;
    functionalBtn.disabled = false;
    largeBtn.disabled = false;
  }
}

loadBtn.addEventListener('click', () => {
  void withUi(async () => {
    await ensureRunner();
  });
});

functionalBtn.addEventListener('click', () => {
  void withUi(() => runFunctional());
});

largeBtn.addEventListener('click', () => {
  void withUi(() => runLarge());
});

// Automation hook: the harness can call these directly and read `results`.
(window as unknown as { spike: unknown }).spike = {
  results,
  fixtureBase,
  get summary() { return summarize(); },
  load: () => withUi(async () => { await ensureRunner(); }),
  runFunctional: () => withUi(() => runFunctional()),
  runLarge: () => withUi(() => runLarge()),
};

setStatus('idle — load FFmpeg to begin', 'idle');
