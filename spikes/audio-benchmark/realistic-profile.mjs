#!/usr/bin/env node
/**
 * Phase 0: realistic-content size probe for the candidate upload profiles.
 *
 * The 120-minute fixture is mostly digital silence, which makes FLAC look tiny
 * and tells us nothing about speech. This script measures the same profiles on
 * (a) synthesized speech (flite) and (b) pink noise as a worst case, so the
 * 15-minute projected chunk size has a defensible range.
 *
 * Synthetic content only; no provider calls.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const work = join(repoRoot, '.local-fixtures', 'realistic');
const evidenceDir = join(repoRoot, 'docs', 'evidence');
const DURATION = 600; // 10 minutes is enough to project a 15-minute chunk.

const PROFILES = [
  { id: 'mp3-48k-mono-16k', ext: 'mp3', args: ['-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k'] },
  { id: 'mp3-64k-mono-16k', ext: 'mp3', args: ['-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k'] },
  { id: 'flac-mono-16k', ext: 'flac', args: ['-ac', '1', '-ar', '16000', '-c:a', 'flac'] },
];

function run(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, cwd });
  if (result.status !== 0) {
    throw new Error(`${cmd} failed (${result.status})\n${args.join(' ')}\n${result.stderr?.toString('utf8')}`);
  }
  return result;
}

function ffmpeg(args, cwd) {
  return run('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], cwd);
}

function probeDuration(path) {
  const out = run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path]);
  return Number(out.stdout.toString('utf8').trim());
}

const SPEECH_TEXT = `
The lecture begins with a review of the previous session and a short summary of the main definitions.
Today we examine the structure of the argument, the evidence presented for it, and the objections that follow.
Notice that the speaker repeats several technical terms in English while explaining them in Arabic.
This mixture of languages is common in university classrooms, and the transcriber must preserve it.
The recording contains long pauses, background noise, and occasional interruptions from students.
A reliable system should keep the original wording, including repetitions and informal expressions.
It should not summarise, paraphrase, or silently correct what the lecturer actually said.
We will compare two recognition services on the same audio and measure the differences carefully.
`.trim();

function ensureSources() {
  mkdirSync(work, { recursive: true });
  const textPath = join(work, 'speech.txt');
  // Repeat the paragraph so flite produces roughly a minute of speech.
  writeFileSync(textPath, Array.from({ length: 8 }, () => SPEECH_TEXT).join('\n\n'), 'utf8');

  const speechPath = join(work, 'speech-10min.wav');
  if (!existsSync(speechPath)) {
    const one = join(work, 'speech-one.wav');
    if (!existsSync(one)) {
      console.log('synthesizing speech with flite');
      ffmpeg(['-f', 'lavfi', '-i', 'flite=textfile=speech.txt', '-ar', '44100', '-ac', '1', one], work);
    }
    const oneDuration = probeDuration(one);
    const loops = Math.ceil(DURATION / oneDuration);
    console.log(`  one pass = ${oneDuration.toFixed(1)} s; looping x${loops}`);
    ffmpeg(['-stream_loop', String(loops), '-i', one, '-t', String(DURATION), '-ar', '44100', '-ac', '1', speechPath]);
  }

  const noisePath = join(work, 'pink-noise-10min.wav');
  if (!existsSync(noisePath)) {
    console.log('generating pink noise (worst case for lossless compression)');
    ffmpeg([
      '-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.3:sample_rate=44100:duration=${DURATION}`,
      '-ac', '2', noisePath,
    ]);
  }
  return { speechPath, noisePath };
}

function measure(sourcePath, sourceLabel) {
  const rows = [];
  for (const profile of PROFILES) {
    const target = join(work, `${sourceLabel}-${profile.id}.${profile.ext}`);
    const started = Date.now();
    ffmpeg(['-i', sourcePath, '-vn', '-map', '0:a:0', ...profile.args, target]);
    const elapsedMs = Date.now() - started;
    const bytes = statSync(target).size;
    const duration = probeDuration(target);
    const bytesPerMinute = bytes / (duration / 60);
    rows.push({
      source: sourceLabel,
      profile: profile.id,
      bytes,
      durationSec: Number(duration.toFixed(2)),
      bytesPerMinute: Math.round(bytesPerMinute),
      projected15MinBytes: Math.round(bytesPerMinute * 15),
      under24MBFor15Min: bytesPerMinute * 15 <= 24_000_000,
      elapsedMs,
    });
  }
  return rows;
}

const { speechPath, noisePath } = ensureSources();
const rows = [...measure(speechPath, 'flite-speech'), ...measure(noisePath, 'pink-noise')];

const report = {
  generatedAt: new Date().toISOString(),
  note: 'Synthetic speech (flite, English) and pink noise. Not real lecture audio and not an ASR accuracy test.',
  durationSec: DURATION,
  rows,
};
mkdirSync(evidenceDir, { recursive: true });
writeFileSync(join(evidenceDir, 'realistic-profile-sizes.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');

const lines = [
  '# Phase 0 — realistic-content size probe',
  '',
  `Generated: ${report.generatedAt}`,
  '',
  '> Synthetic speech (flite, English) and pink noise. Sizes are decimal bytes.',
  '> This is a compression-size probe only, not an ASR accuracy test.',
  '',
  '| Content | Profile | Bytes/min | Projected 15-min chunk | Under 24 MB |',
  '|---|---|---:|---:|:--:|',
];
for (const r of rows) {
  lines.push(`| ${r.source} | ${r.profile} | ${r.bytesPerMinute.toLocaleString('en-US')} | ` +
    `${(r.projected15MinBytes / 1_000_000).toFixed(2)} MB | ${r.under24MBFor15Min ? 'yes' : 'NO'} |`);
}
writeFileSync(join(evidenceDir, 'realistic-profile-sizes.md'), lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
