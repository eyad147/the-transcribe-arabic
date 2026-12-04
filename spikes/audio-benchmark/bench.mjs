#!/usr/bin/env node
/**
 * Phase 0 audio-quality / upload-profile benchmark.
 *
 * Runs the candidate conversion profiles on synthetic fixtures with the native
 * ffmpeg binary, measures output size and duration, extracts overlapping chunks
 * with input seeking, and measures seek accuracy using exact-time beeps.
 *
 * It does NOT call any transcription provider. Accuracy comparison requires live
 * credentials + real lecture audio and is tracked separately in TASKS.md.
 *
 * Usage: node bench.mjs [--quick]
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planChunks } from './chunk-plan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const fixtures = join(repoRoot, '.local-fixtures');
const outDir = join(fixtures, 'bench-out');
const evidenceDir = join(repoRoot, 'docs', 'evidence');

const QUICK = process.argv.includes('--quick');
const CHUNKS_ONLY = process.argv.includes('--chunks-only');
const LONG = join(fixtures, 'lecture-120min.mp3');
const SHORT = join(fixtures, 'format-sample.mp3');
const BEEP_MS = [61_234, 901_234, 7_199_000];

/** Production candidate profiles. Keep in sync with the frontend settings. */
const PROFILES = [
  { id: 'mp3-48k-mono-16k', ext: 'mp3', mime: 'audio/mpeg', args: ['-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k'] },
  { id: 'mp3-64k-mono-16k', ext: 'mp3', mime: 'audio/mpeg', args: ['-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k'] },
  { id: 'flac-mono-16k', ext: 'flac', mime: 'audio/flac', args: ['-ac', '1', '-ar', '16000', '-c:a', 'flac'] },
];

function run(cmd, args) {
  const started = performance.now();
  const result = spawnSync(cmd, args, { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 });
  const elapsedMs = Math.round(performance.now() - started);
  if (result.status !== 0) {
    throw new Error(`${cmd} failed (${result.status})\n${args.join(' ')}\n${result.stderr?.toString('utf8')}`);
  }
  return { stdout: result.stdout, stderr: result.stderr?.toString('utf8') ?? '', elapsedMs };
}

function ffmpeg(args) {
  return run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args]);
}

function probe(path) {
  const { stdout } = run('ffprobe', [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path,
  ]);
  const data = JSON.parse(stdout.toString('utf8'));
  const audio = (data.streams ?? []).find((s) => s.codec_type === 'audio');
  const video = (data.streams ?? []).filter((s) => s.codec_type === 'video');
  return {
    durationSec: Number(data.format?.duration ?? 0),
    sizeBytes: Number(data.format?.size ?? statSync(path).size),
    formatName: data.format?.format_name ?? 'unknown',
    audio: audio
      ? {
          codec: audio.codec_name,
          channels: audio.channels,
          channelLayout: audio.channel_layout ?? null,
          sampleRate: Number(audio.sample_rate),
          durationSec: Number(audio.duration ?? data.format?.duration ?? 0),
        }
      : null,
    videoStreams: video.length,
    audioStreams: (data.streams ?? []).filter((s) => s.codec_type === 'audio').length,
  };
}

/** Decode a file to 16 kHz mono s16 PCM in memory and return the first loud onset. */
function beepOnsetSeconds(path) {
  const { stdout } = run('ffmpeg', ['-v', 'error', '-i', path, '-f', 's16le', '-ac', '1', '-ar', '16000', '-']);
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2));
  // 1 kHz tone crosses zero every 0.5 ms, so "N consecutive loud samples" is the
  // wrong detector. Scan 10 ms windows and report the first loud sample inside
  // the first window whose peak is clearly above MP3 silence noise.
  const window = 160;
  const quiet = 300;
  const loud = 1000;
  for (let start = 0; start + window <= samples.length; start += window) {
    let peak = 0;
    for (let i = start; i < start + window; i += 1) {
      const v = Math.abs(samples[i]);
      if (v > peak) peak = v;
    }
    if (peak > loud) {
      let i = start;
      while (i < start + window && Math.abs(samples[i]) <= quiet) i += 1;
      return i / 16000;
    }
  }
  return null;
}

const round = (n, d = 3) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d);

function convertWhole(input, profile, label) {
  const target = join(outDir, `${label}.${profile.ext}`);
  const res = ffmpeg(['-i', input, '-vn', '-map', '0:a:0', ...profile.args, target]);
  const p = probe(target);
  return {
    profile: profile.id,
    mime: profile.mime,
    path: target,
    sizeBytes: p.sizeBytes,
    sizeMB: round(p.sizeBytes / 1_000_000, 2),
    durationSec: round(p.durationSec, 2),
    channels: p.audio?.channels,
    sampleRate: p.audio?.sampleRate,
    elapsedMs: res.elapsedMs,
    realtimeFactor: round(p.durationSec / (res.elapsedMs / 1000), 1),
    bytesPerMinute: Math.round(p.sizeBytes / (p.durationSec / 60)),
  };
}

function extractChunk(input, startSec, durationSec, profile, outPath, seekMode) {
  // Input seeking (-ss before -i) is the production candidate: it avoids
  // decoding the whole file for every chunk.
  const seekArgs = seekMode === 'input'
    ? ['-ss', String(startSec), '-i', input, '-t', String(durationSec)]
    : ['-i', input, '-ss', String(startSec), '-t', String(durationSec)];
  const res = ffmpeg([...seekArgs, '-vn', '-map', '0:a:0', ...profile.args, outPath]);
  return { elapsedMs: res.elapsedMs };
}

function main() {
  if (!existsSync(SHORT) || !existsSync(LONG)) {
    throw new Error('fixtures missing; run `npm run fixtures` in spikes/audio-benchmark first');
  }
  mkdirSync(outDir, { recursive: true });
  mkdirSync(evidenceDir, { recursive: true });

  const ffmpegVersion = (run('ffmpeg', ['-version']).stdout.toString('utf8').split('\n')[0] ?? '').trim();
  const report = {
    generatedAt: new Date().toISOString(),
    tool: { ffmpegVersion, node: process.version, platform: `${process.platform} ${process.arch}` },
    note: 'Synthetic fixtures only. No provider calls. Sizes are bytes (decimal MB).',
    sources: { long: probe(LONG), short: probe(SHORT) },
    wholeFileProfiles: [],
    chunking: null,
    seekComparison: null,
  };

  console.log('source:', JSON.stringify(report.sources.long));
  console.log('\n== whole-file conversion: 120 min source ==');
  if (CHUNKS_ONLY) {
    console.log('  skipped (--chunks-only)');
  } else if (!QUICK) {
    for (const profile of PROFILES) {
      const result = convertWhole(LONG, profile, `long-${profile.id}`);
      report.wholeFileProfiles.push(result);
      console.log(`  ${profile.id.padEnd(18)} ${String(result.sizeMB).padStart(7)} MB  ` +
        `${result.durationSec}s  ${result.elapsedMs} ms  x${result.realtimeFactor} realtime`);
    }
  } else {
    for (const profile of PROFILES) {
      const result = convertWhole(SHORT, profile, `short-${profile.id}`);
      report.wholeFileProfiles.push({ ...result, note: 'quick mode: 30 s source' });
      console.log(`  ${profile.id.padEnd(18)} ${String(result.sizeMB).padStart(7)} MB  ` +
        `${result.durationSec}s  ${result.elapsedMs} ms`);
    }
  }

  console.log('\n== overlapping chunks from the 120 min source (input seeking) ==');
  const chunkSec = 900;
  const overlapSec = 8;
  const durationSec = report.sources.long.durationSec;
  const plan = planChunks({ durationSec, chunkSec, overlapSec });
  const profile = PROFILES[0];
  const chunks = [];
  for (const chunk of plan) {
    const outPath = join(outDir, `chunk-${String(chunk.index).padStart(4, '0')}.${profile.ext}`);
    const timing = extractChunk(LONG, chunk.startSec, chunk.durationSec, profile, outPath, 'input');
    const p = probe(outPath);
    // Expected beep onset inside this chunk, from the absolute beep positions.
    const absoluteBeep = BEEP_MS.map((ms) => ms / 1000).find(
      (t) => t >= chunk.startSec && t < chunk.endSec,
    );
    const expected = absoluteBeep == null ? null : absoluteBeep - chunk.startSec;
    const measured = absoluteBeep == null ? null : beepOnsetSeconds(outPath);
    chunks.push({
      index: chunk.index,
      startSec: chunk.startSec,
      plannedDurationSec: chunk.durationSec,
      actualDurationSec: round(p.durationSec, 3),
      sizeBytes: p.sizeBytes,
      sizeMB: round(p.sizeBytes / 1_000_000, 3),
      under24MB: p.sizeBytes <= 24_000_000,
      elapsedMs: timing.elapsedMs,
      expectedBeepSec: expected == null ? null : round(expected, 3),
      measuredBeepSec: measured == null ? null : round(measured, 3),
      beepErrorMs: expected == null || measured == null ? null : round((measured - expected) * 1000, 1),
    });
    console.log(`  chunk ${chunk.index}: ${chunk.startSec}-${chunk.endSec}s  ` +
      `${chunks.at(-1).sizeMB} MB  ${chunks.at(-1).actualDurationSec}s  ` +
      `beep err ${chunks.at(-1).beepErrorMs ?? 'n/a'} ms`);
  }
  const maxSize = Math.max(...chunks.map((c) => c.sizeBytes));
  report.chunking = {
    profile: profile.id,
    chunkSec,
    overlapSec,
    chunkCount: chunks.length,
    maxChunkBytes: maxSize,
    maxChunkMB: round(maxSize / 1_000_000, 3),
    allUnder24MB: chunks.every((c) => c.under24MB),
    maxAbsBeepErrorMs: Math.max(...chunks.filter((c) => c.beepErrorMs != null).map((c) => Math.abs(c.beepErrorMs))),
    chunks,
  };

  console.log('\n== -ss before vs after -i (chunk 1: 892-1792 s) ==');
  const compare = {};
  for (const mode of ['input', 'output']) {
    const outPath = join(outDir, `seek-${mode}.${profile.ext}`);
    const timing = extractChunk(LONG, 892, 900, profile, outPath, mode);
    const p = probe(outPath);
    const measured = beepOnsetSeconds(outPath);
    compare[mode] = {
      elapsedMs: timing.elapsedMs,
      actualDurationSec: round(p.durationSec, 3),
      sizeBytes: p.sizeBytes,
      expectedBeepSec: round(BEEP_MS[1] / 1000 - 892, 3),
      measuredBeepSec: measured == null ? null : round(measured, 3),
    };
    console.log(`  -ss ${mode === 'input' ? 'before' : 'after'} -i: ${timing.elapsedMs} ms, ` +
      `beep ${compare[mode].measuredBeepSec}s (expected ${compare[mode].expectedBeepSec}s)`);
  }
  report.seekComparison = compare;

  const jsonPath = join(evidenceDir, 'audio-benchmark.json');
  writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n', 'utf8');

  const md = renderMarkdown(report);
  writeFileSync(join(evidenceDir, 'audio-benchmark.md'), md, 'utf8');
  console.log('\nwrote', jsonPath);
  console.log('wrote', join(evidenceDir, 'audio-benchmark.md'));
}

function renderMarkdown(r) {
  const lines = [];
  lines.push('# Phase 0 — audio profile benchmark (synthetic fixtures)', '');
  lines.push(`Generated: ${r.generatedAt}`);
  lines.push(`Tooling: \`${r.tool.ffmpegVersion}\`, Node ${r.tool.node}, ${r.tool.platform}.`);
  lines.push('');
  lines.push('> Synthetic fixtures only. No provider calls were made. Sizes are decimal MB.');
  lines.push('');
  lines.push('## Source');
  lines.push('');
  const s = r.sources.long;
  lines.push(`- 120 min fixture: ${(s.sizeBytes / 1_000_000).toFixed(2)} MB, ${s.durationSec.toFixed(1)} s, ` +
    `${s.audio?.codec}, ${s.audio?.channels} ch, ${s.audio?.sampleRate} Hz.`);
  lines.push('');
  lines.push('## Whole-file conversion (16 kHz mono)');
  lines.push('');
  lines.push('| Profile | Size | Duration | Wall time | Realtime factor | Bytes/minute |');
  lines.push('|---|---:|---:|---:|---:|---:|');
  for (const p of r.wholeFileProfiles) {
    lines.push(`| ${p.profile}${p.note ? ' (30 s source)' : ''} | ${p.sizeMB} MB | ${p.durationSec} s | ` +
      `${(p.elapsedMs / 1000).toFixed(1)} s | x${p.realtimeFactor} | ${p.bytesPerMinute} |`);
  }
  lines.push('');
  if (r.chunking) {
    const c = r.chunking;
    lines.push('## Overlapping chunk extraction');
    lines.push('');
    lines.push(`Profile \`${c.profile}\`, chunk ${c.chunkSec} s, overlap ${c.overlapSec} s, ` +
      `${c.chunkCount} chunks. Max chunk ${c.maxChunkMB} MB; all under 24,000,000 bytes: ${c.allUnder24MB}.`);
    lines.push('');
    lines.push('| # | Start s | Planned s | Actual s | Size MB | Under 24 MB | Beep error ms |');
    lines.push('|---:|---:|---:|---:|---:|:--:|---:|');
    for (const ch of c.chunks) {
      lines.push(`| ${ch.index} | ${ch.startSec} | ${ch.plannedDurationSec} | ${ch.actualDurationSec} | ` +
        `${ch.sizeMB} | ${ch.under24MB ? 'yes' : 'NO'} | ${ch.beepErrorMs ?? 'n/a'} |`);
    }
    lines.push('');
  }
  if (r.seekComparison) {
    lines.push('## `-ss` placement');
    lines.push('');
    lines.push('| Placement | Wall time | Actual duration | Beep onset |');
    lines.push('|---|---:|---:|---:|');
    for (const [mode, v] of Object.entries(r.seekComparison)) {
      lines.push(`| ${mode === 'input' ? 'before `-i` (input seek)' : 'after `-i` (output seek)'} | ` +
        `${(v.elapsedMs / 1000).toFixed(1)} s | ${v.actualDurationSec} s | ` +
        `${v.measuredBeepSec} s (expected ${v.expectedBeepSec} s) |`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

main();
