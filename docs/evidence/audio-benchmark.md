# Phase 0 — audio profile benchmark (synthetic fixtures)

Generated: 2026-12-04T08:40:33.686Z
Tooling: `ffmpeg version 9.0.2-full_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers`, Node v24.18.0, win32 x64.

> Synthetic fixtures only. No provider calls were made. Sizes are decimal MB.

## Source

- 120 min fixture: 100.80 MB, 7200.0 s, mp3, 2 ch, 44100 Hz.

## Whole-file conversion (16 kHz mono)

| Profile | Size | Duration | Wall time | Realtime factor | Bytes/minute |
|---|---:|---:|---:|---:|---:|
| mp3-48k-mono-16k | 43.2 MB | 7200 s | 7.4 s | x969.3 | 360006 |
| mp3-64k-mono-16k | 57.6 MB | 7200 s | 8.0 s | x897.3 | 480008 |
| flac-mono-16k | 4.64 MB | 7200 s | 6.3 s | x1142 | 38650 |

## Overlapping chunk extraction

Profile `mp3-48k-mono-16k`, chunk 900 s, overlap 8 s, 9 chunks. Max chunk 5.401 MB; all under 24,000,000 bytes: true.

| # | Start s | Planned s | Actual s | Size MB | Under 24 MB | Beep error ms |
|---:|---:|---:|---:|---:|:--:|---:|
| 0 | 0 | 900 | 900 | 5.401 | yes | 0.1 |
| 1 | 892 | 900 | 900 | 5.401 | yes | -0.1 |
| 2 | 1784 | 900 | 900 | 5.401 | yes | n/a |
| 3 | 2676 | 900 | 900 | 5.401 | yes | n/a |
| 4 | 3568 | 900 | 900 | 5.401 | yes | n/a |
| 5 | 4460 | 900 | 900 | 5.401 | yes | n/a |
| 6 | 5352 | 900 | 900 | 5.401 | yes | n/a |
| 7 | 6244 | 900 | 900 | 5.401 | yes | n/a |
| 8 | 7136 | 64 | 64 | 0.385 | yes | 0.1 |

## `-ss` placement

| Placement | Wall time | Actual duration | Beep onset |
|---|---:|---:|---:|
| before `-i` (input seek) | 1.0 s | 900 s | 9.234 s (expected 9.234 s) |
| after `-i` (output seek) | 1.8 s | 900 s | 9.234 s (expected 9.234 s) |
