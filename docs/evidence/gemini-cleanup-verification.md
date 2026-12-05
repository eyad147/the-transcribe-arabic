# Gemini Clean-up Verification — Official Docs Evidence

**Purpose:** Verify whether an OPTIONAL text-only clean-up feature (Arabic lecture transcript punctuation/paragraphing) can use Google Gemini's free tier safely.
**Scope:** Documentation research only. No API calls, no secrets, no deployment.
**Access date:** 2026-12-04
**Sources used:** ai.google.dev (pricing, terms, model pages) and aistudio.google.com/docs (rate limits, model specs). All pages fetched via `webfetch` as clean markdown.

---

## 1. Free-tier text models ("Free Tier: Free of charge")

The pricing page (`https://ai.google.dev/pricing`) lists a "Free Tier" column per model/tier. The following TEXT-capable models show `Free of charge` for input and output (price rows) in their pricing tables:

| Model ID | Page section | Free Tier input/output | Free Tier context caching | Used to improve products (Free) |
|---|---|---|---|---|
| `gemini-4-hydrogen` | `https://ai.google.dev/pricing#gemini-4-hydrogen` | Free of charge (Standard, Batch, Flex, Priority) | Free of charge | Yes |
| `gemini-3.8-flash` | `https://ai.google.dev/pricing#gemini-3.8-flash` | Free of charge (Standard, Priority; Batch/Flex not available free) | Free of charge (Standard, Priority) | Yes |
| `gemini-3.6-flash` | `https://ai.google.dev/pricing#gemini-3.6-flash` | Free of charge (Standard, Priority; Batch/Flex not available free) | Free of charge (Standard, Priority) | Yes |
| `gemini-3.5-flash-lite` | `https://ai.google.dev/pricing#gemini-3.5-flash-lite` | Free of charge (Standard, Batch, Priority; Flex not available free) | Not available (free) | Yes |

Also marked free but audio/transcribe-focused (not general text clean-up models): `gemini-4-live`, `gemini-4-live-translate`, `gemini-3.5-transcribe-live`, `gemini-3.5-transcribe`.

NOT available on Free tier: `gemini-4-carbon`, `gemini-4-neon`, `gemini-4-argon` (deprecated), `genie-4` ("available on the paid tier of the Gemini API").

Note: Every free-tier model table row "Used to improve our products" = `[Yes](/docs/terms)` for the Free tier and `[No](/docs/terms)` for Paid tier (see sections 3–4 below).

---

## 2. Per-model RPM/TPM/RPD: published on docs or only after login?

**NOT published on the docs site for the free-tier text models.** The rate limits page states:

> "Rate limits depend on a variety of factors (such as your usage tier) and can be viewed in Google AI Studio."  
> "Specified rate limits are not guaranteed and actual capacity may vary."  
> Source: `https://aistudio.google.com/docs/rate-limits#current-rate-limits` (accessed 2026-12-04)

The page only publishes concrete per-model RPM/TPM/RPD tables for `gemini-4-live` (Free: TPM 65,000), `gemini-4-live-translate` (Free: TPM 20,000), `gemini-omni-1.2-flash` (Free: Not supported), `genie-4` (Free: Not supported), and `gemini-decision-1` (Free: RPM 200 / TPM 50,000 / RPD 10,000). There is **no published per-model RPM/TPM/RPD table for `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, or `gemini-3.5-flash-lite`**.

**Where a user must check their own limits:** Google AI Studio, after login: `https://aistudio.google.com/rate-limit?timeRange=last-28-days` ("View your active rate limits in AI Studio", linked from the rate-limits page). Rate limits are applied per project, not per API key; RPD quotas reset at midnight Pacific time.

---

## 3. Data-use terms for Unpaid Services

Source: `https://ai.google.dev/terms` (Effective March 23, 2026), section "Unpaid Services" → "How Google Uses Your Data" (`https://ai.google.dev/terms#data-use-unpaid`), accessed 2026-12-04.

Exact quotes:

> "When you use Unpaid Services, including, for example, Google AI Studio and the unpaid quota on Gemini API, Google uses the content you submit to the Services and any generated responses to provide, improve, and develop Google products and services and machine learning technologies, including Google's enterprise features, products, and services, consistent with our Privacy Policy."

> "To help with quality and improve our products, human reviewers may read, annotate, and process your API input and output. Google takes steps to protect your privacy as part of this process. This includes disconnecting this data from your Google Account, API key, and Cloud project before reviewers see or annotate it. **Do not submit sensitive, confidential, or personal information to the Unpaid Services.**"

So: **submitted content and responses ARE used to improve Google products** under Unpaid Services, and **human reviewers may read input/output** (de-identified from account/API key/Cloud project).

---

## 4. Data-use terms for Paid Services

Source: `https://ai.google.dev/terms` (Effective March 23, 2026), section "Paid Services" → "How Google Uses Your Data" (`https://ai.google.dev/terms#data-use-paid`), accessed 2026-12-04.

Exact quote:

> "When you use Paid Services, including, for example, the paid quota of the Gemini API, Google doesn't use your prompts (including associated system instructions, cached content, and files such as images, videos, or documents) or responses to improve our products, and will process your prompts and responses in accordance with the Data Processing Addendum for Products Where Google is a Data Processor."

Related retention logging clause:

> "For Paid Services, Google logs prompts and responses for a limited period of time, solely for detecting and preventing violations of the Prohibited Use Policy to maintain the safety and security of the Services, and any required legal or regulatory disclosures."

So: prompts/responses are **not** used for product improvement under Paid Services (only logged for a limited period for safety/legal purposes).

---

## 5. EEA / Switzerland / UK differences

Source: `https://ai.google.dev/terms`, accessed 2026-12-04.

Exact quotes:

> "You may use only Paid Services when making API Clients available to users in the European Economic Area, Switzerland, or the United Kingdom." (`https://ai.google.dev/terms#use-restrictions`)

> "If you're in the European Economic Area, Switzerland, or the United Kingdom, the terms under "How Google uses Your Data" in "Paid Services" apply to all Services, including Google AI Studio and unpaid quota in the Gemini API, even though they are offered free of charge." (`https://ai.google.dev/terms#data-use-unpaid`)

So: yes, the terms differ — for EEA/Switzerland/UK users, Paid Services data-use terms (no product improvement) apply even to unpaid/free quota; and free-tier API clients may not be made available to users in those regions at all (only Paid Services).

---

## 6. Documented context-window and max-output limits for free-tier text models

Source: individual model pages on `https://aistudio.google.com/docs/models/`, accessed 2026-12-04.

| Model ID | Context window | Max output | Source |
|---|---|---|---|
| `gemini-4-hydrogen` | Context window (unified input and output token limit) 1,048,576 tokens | 65,536 (default synchronous) / up to 1,048,576 with long decode | `https://aistudio.google.com/docs/models/gemini-4-hydrogen.md#gemini-4-hydrogen` |
| `gemini-3.8-flash` | Input token limit 1,048,576 | Output token limit 65,536 | `https://aistudio.google.com/docs/models/gemini-3.8-flash.md#gemini-38-flash` |
| `gemini-3.6-flash` | Input token limit 1,048,576 | Output token limit 65,536 | `https://aistudio.google.com/docs/models/gemini-3.6-flash.md#gemini-36-flash` |
| `gemini-3.5-flash-lite` | Input token limit 1,048,576 | Output token limit 65,536 | `https://aistudio.google.com/docs/models/gemini-3.5-flash-lite.md#gemini-35-flash-lite` |

All four free-tier text models support a 1M-token context window and 65,536-token default max output, which is ample for clean-up of lecture-transcript sections (1,500–2,500 words plus ~100 words context).

---

## 7. Documented retention period for unpaid-tier prompts

**The docs do not publish a specific retention period for unpaid-tier prompts.** The Unpaid Services section states content is used "to provide, improve, and develop Google products and services and machine learning technologies... consistent with our Privacy Policy," but gives no retention duration.

By contrast, the Paid Services section only says "Google logs prompts and responses for a limited period of time, solely for detecting and preventing violations..." — no specific number of days either.

A 30-day retention figure exists only for Grounding with Google Search (`https://ai.google.dev/terms#data-collection`), which is not relevant to general unpaid-tier text clean-up.

**UNVERIFIED:** actual retention duration for unpaid-tier prompts/responses. Would confirm via the Google Privacy Policy (`https://policies.google.com/privacy`) referenced in the terms, or a direct statement in the terms — neither publishes a number for unpaid-tier general usage.

---

## Summary table

| Claim | Value | Source | Accessed |
|---|---|---|---|
| Free-tier text models with "Free of charge" input/output | `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite` | `https://ai.google.dev/pricing` | 2026-12-04 |
| Per-model free-tier RPM/TPM/RPD published on docs | Not published for text models; only for Live/Live-Translate/Omni/Genie/Decision 1 | `https://aistudio.google.com/docs/rate-limits#current-rate-limits` | 2026-12-04 |
| Where to check own free-tier rate limits | Google AI Studio after login | `https://aistudio.google.com/rate-limit?timeRange=last-28-days` | 2026-12-04 |
| Unpaid Services: content used to improve products | Yes | `https://ai.google.dev/terms#data-use-unpaid` | 2026-12-04 |
| Unpaid Services: human reviewers may read input/output | Yes (de-identified) | `https://ai.google.dev/terms#data-use-unpaid` | 2026-12-04 |
| Paid Services: prompts/responses used for product improvement | No | `https://ai.google.dev/terms#data-use-paid` | 2026-12-04 |
| EEA/Switzerland/UK: free-tier API clients for users in region | Not allowed (Paid Services only) | `https://ai.google.dev/terms#use-restrictions` | 2026-12-04 |
| EEA/Switzerland/UK: Paid data-use terms apply to unpaid quota | Yes | `https://ai.google.dev/terms#data-use-unpaid` | 2026-12-04 |
| Context window (free text models) | 1,048,576 tokens | model pages (gemini-4-hydrogen, gemini-3.8-flash, gemini-3.6-flash, gemini-3.5-flash-lite) | 2026-12-04 |
| Max output (free text models) | 65,536 default / up to 1M with long decode (Hydrogen) | model pages | 2026-12-04 |
| Published retention period for unpaid-tier prompts | None published | `https://ai.google.dev/terms` | 2026-12-04 |

---

## Implication for this project

**Clean-up should default to OFF.** Under the Gemini free (Unpaid) tier, transcript text submitted for clean-up and the generated responses are used by Google to improve its products, and human reviewers may read input/output (de-identified from account/API key/project). The terms explicitly warn: "Do not submit sensitive, confidential, or personal information to the Unpaid Services." Lecture transcripts may contain personal or confidential content, so opt-in clean-up is the safe default.

**UI warning required:** Before enabling clean-up, the UI must show a clear notice that (a) transcript text will be sent to Google Gemini, (b) on the free tier the content and responses may be used to improve Google products and may be read by human reviewers, (c) no sensitive/confidential/personal information should be submitted, and (d) clean-up is optional and never overwrites the verbatim transcript. The clean-up provider key (if used) must be stored only as a Worker secret (`GEMINI_API_KEY`), never in the frontend. Free quota/rate limits are not guaranteed and can change; display remaining quota as "unknown" unless verified from the user's AI Studio dashboard.

---

## UNVERIFIED items

1. Exact free-tier RPM/TPM/RPD for `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite` — not published on docs; would confirm by logging into AI Studio at `https://aistudio.google.com/rate-limit`.
2. Actual retention duration for unpaid-tier prompts/responses — not published in the terms; would confirm via the referenced Google Privacy Policy or a direct terms statement.
3. Whether free-tier quotas include a daily-refilling allowance — the docs do not state this; do not claim it.

## Live clean-up smoke — 2026-12-05

- Local Worker (wrangler dev) with `GEMINI_API_KEY` set from a user-supplied key (never printed, not persisted; `.dev.vars` scrubbed after the test; nothing in git).
- Model resolved: `gemini-3.5-flash-lite` (default `DEFAULT_GEMINI_MODEL`, override `GEMINI_MODEL`).
- Request: POST /api/clean (signed session) with Arabic `text` (168 chars) + `dialect=Egyptian Arabic`.
- Result: **200 OK** `ok=true`, `meta.truncated=false`, `elapsedMs=3289`.
- Sample (synthetic, no real data): unpunctuated MSA input returned with correct commas/paragraphing; no wording, repetitions, dialect, or technical-term changes; no invented content.
- Without the key, the same call returns **503 `cleanup_disabled`** and `GET /api/capabilities` reports `cleanup.configured=false`.

