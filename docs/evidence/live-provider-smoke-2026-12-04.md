# Live Provider Smoke Test — Evidence

**Date:** 2026-12-04
**Harness:** ad-hoc Node script (kept out of the repo; not committed), run from the repo root
**Audio under test:** `.local-fixtures/bench-out/chunk-0000.mp3` — synthetic 15-minute chunk, 5,400,692 bytes, 900 s, 16 kHz mono MP3 48 kbps
**Providers:** Cohere (`cohere-transcribe-arabic-07-2026`, language `ar`) and Groq (`whisper-large-v3`, language `ar`)
**Keys:** user-provided, passed via environment variables only; never written to disk or committed.

## What was sent

```js
const fd = new FormData();
fd.append('model', 'cohere-transcribe-arabic-07-2026');
fd.append('language', 'ar');
fd.append('file', new Blob([buf], { type: 'audio/mpeg' }), 'chunk-0000.mp3');
```

Groq variant additionally appended `response_format: 'json'`.

## Cohere — two attempts

| Attempt | Multipart field order | Result | Detail |
|---|---|---|---|
| 1 | file, model, language | **400** | `invalid request: all form fields (model, language) must appear before the file part in the multipart body` |
| 2 | model, language, file | **200 OK** | Returned `{ "text": "..." }` with Arabic content; accepted the same 5,400,692-byte / 900 s chunk |

**Conclusion: the hosted Cohere API accepts the ~15-minute chunk (file-size and duration wise).**
The first failure was a bug in the smoke script, not in the intended provider contract; the corrected
field order is also the order the Worker spike's streaming multipart envelope emits (fields before file),
so the production transport design is consistent with the live requirement.

## Groq — one attempt

| Attempt | Multipart field order | Result | Detail |
|---|---|---|---|
| 1 | file, model, language, response_format | **200 OK** | Returned `{ "text": "...", "x_groq": { "id": "req_..." } }` |

**Conclusion: the hosted Groq API accepts the ~15-minute chunk.** Groq accepted the same 5,400,692-byte
file and returned transcription plus request metadata.

## Implications

1. **Default chunk duration (15 min) is now live-proven for both providers** with an acceptable file size
   (~5.4 MB, 22% of the 24,000,000-byte conservative cap). The fallback chunk ladder (10 / 8 / 5–6 min) is not
   required based on this evidence.
2. **Cohere multipart field ordering contract captured:** `model` and `language` must precede the `file` part.
   The Worker spike already builds the envelope with fields before the file — verified locally against the mock
   and now consistent with the live requirement.
3. Transcription of the synthetic chunk produced Arabic text; real-lecture accuracy comparison remains open
   (Phase 10).

## Limitations

- Audio is synthetic (silence + beeps + generated text patterns), not a real lecture. Duration acceptance is
  content-independent in principle but should still be re-verified on a real ~100 MB / 120-minute recording.
- Groq metadata (`x_groq.id`) confirms the request reached Groq's transcription path.
- API quota consumption from these smoke calls is not itemized here; see provider dashboards.

## Reproduce

```bash
node /C:/Users/eyadm/AppData/Local/Temp/opencode/live-smoke.mjs   # with COHERE_API_KEY / GROQ_API_KEY in env
```

The script reads keys from `process.env` only and sends the synthetic chunk from
`.local-fixtures/bench-out/chunk-0000.mp3`.
