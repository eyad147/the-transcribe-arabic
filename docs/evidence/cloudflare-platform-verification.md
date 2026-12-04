# Cloudflare Workers Platform Verification

Purpose: verify current official Cloudflare documentation facts needed to design a Worker that accepts raw audio bytes from a browser and streams them as multipart/form-data to an external transcription provider (Cohera, Groq). Documentation research only — no provider requests, no secrets, no deployment.

Method: fetched pages from developers.cloudflare.com only. "Accessed" date = 2026-12-04 (today). All quotes are verbatim from the fetched pages. Anything not confirmed is marked UNVERIFIED with what would be needed to confirm it.

## Source pages and dateModified

| Page | URL | dateModified (from page JSON-LD) |
| --- | --- | --- |
| Workers platform limits | https://developers.cloudflare.com/workers/platform/limits/ | 2026-11-25 |
| Workers Fetch API | https://developers.cloudflare.com/workers/runtime-apis/fetch/ | 2026-11-29 |
| Workers Request API | https://developers.cloudflare.com/workers/runtime-apis/request/ | 2026-11-29 |
| Workers Response API | https://developers.cloudflare.com/workers/runtime-apis/response/ | 2026-11-18 |
| Workers Streams API | https://developers.cloudflare.com/workers/runtime-apis/streams/ | 2026-06-15 |
| Rate limiting rules | https://developers.cloudflare.com/waf/rate-limiting-rules/ | 2026-08-25 |
| CORS header proxy example (Workers) | https://developers.cloudflare.com/workers/examples/cors-header-proxy/ | 2026-10-08 |
| Cloudflare One CORS (contrast: platform handles preflight) | https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/a.8edba55420d736a80dcb4c77bd677a7f0287ad285775977f5450c819167d56ea.md | (not captured) |

## 1. Workers Free plan limits relevant here

Source: https://developers.cloudflare.com/workers/platform/limits/ (dateModified 2026-11-25)

**CPU time per HTTP request (Free): 10 ms.**
> CPU time measures how long the CPU spends executing your Worker code. Waiting on network requests (such as `fetch()` calls, KV reads, or database queries) does **not** count toward CPU time.
> | CPU time per HTTP request | Workers Free: 10 ms | Workers Paid: 5 min |

**Memory per isolate: 128 MB.**
> Each isolate can consume up to 128 MB of memory, including the JavaScript heap and WebAssembly allocations. This limit is per-isolate, not per-invocation.
> | Memory per isolate | Value: 128 MB |

**Incoming request body size limit (Free Cloudflare plan): 100 MB.**
> For incoming requests to a Worker on your domain, request body size limits depend on the domain's Cloudflare plan, not your Workers plan. Requests exceeding these limits return a `413 Request entity too large` error.
> | Cloudflare Plan | Maximum request body size | Free: 100 MB |

**Subrequests per invocation (Free): 50.**
> A subrequest is any request a Worker makes using the Fetch API...
> | Subrequests per invocation | Workers Free: 50 | Workers Paid: 10,000 |

**Wall-clock duration for HTTP-triggered Workers: no hard limit.**
> There is no hard limit on duration for HTTP-triggered Workers. As long as the client remains connected, the Worker can continue processing, making subrequests, and streaming a response body.
> | Trigger type | Duration limit | HTTP request: No limit |

**Other context (Free): 100,000 requests/day; 6 simultaneous outgoing connections/request; 64 MiB Worker size; 1 second startup time.** These are not transcription-critical but bound the design (e.g. 50 subrequests = 50 chunk uploads max per invocation).

## 2. Outgoing `fetch()` body: generic `ReadableStream` vs `FixedLengthStream`

Source: https://developers.cloudflare.com/workers/runtime-apis/request/ ("Set the `Content-Length` header" section) and https://developers.cloudflare.com/workers/runtime-apis/response/ (identical section), both dateModified 2026-11-29 / 2026-11-18.

The runtime sets `Content-Length` automatically based on the body data source; manually set values are ignored:

> The `Content-Length` header will be automatically set by the runtime based on whatever the data source for the `Request` is. Any value manually set by user code in the `Headers` will be ignored. To have a `Content-Length` header with a specific value specified, the `body` of the `Request` must be either a `FixedLengthStream` or a fixed-length value just as a string or `TypedArray`.

Encoding behavior by body type:

> A `FixedLengthStream` is an identity `TransformStream` that permits only a fixed number of bytes to be written to it.
> Using any other type of `ReadableStream` as the body of a request will result in Chunked-Encoding being used.

Conclusion (stated in docs, not merely implied):
- `FixedLengthStream` (or string/TypedArray) → `Content-Length` set by runtime.
- Any other `ReadableStream` → chunked transfer encoding (`Transfer-Encoding: chunked`), no `Content-Length`.

This is **guaranteed by docs** for the Workers Request/Response constructors.

## 3. `FixedLengthStream` availability and constructor semantics

Source: https://developers.cloudflare.com/workers/runtime-apis/request/ and /response/ (dateModified 2026-11-29 / 2026-11-18).

- `FixedLengthStream` **is available** in the Workers runtime; it is referenced in the Request/Response constructor documentation with a runnable example.
- Constructor semantics (from the documented example): `new FixedLengthStream(n)` where `n` is the fixed byte count; returns `{ writable, readable }`; you write exactly `n` bytes via the writer then call `writer.end()`; pass `readable` as the request/response body.
  ```js
  const { writable, readable } = new FixedLengthStream(11);
  const enc = new TextEncoder();
  const writer = writable.getWriter();
  writer.write(enc.encode("hello world"));
  writer.end();
  const req = new Request('https://example.org', { method: 'POST', body: readable });
  ```
- `FixedLengthStream` has **no dedicated page** in the Workers docs index (the Streams page lists only ReadableStream, BYOBReader, DefaultReader, TransformStream, WritableStream, DefaultWriter). It is documented only inline on the Request/Response pages.
- **UNVERIFIED:** exact behavior if fewer bytes than declared are written (does the stream close / is `Content-Length` still sent / does it error?). Docs state it "permits only a fixed number of bytes to be written to it," which implies writing *more* than declared is not permitted, but the precise error semantics for over- and under-writing are not stated. Confirm by checking workerd source/runtime docs or empirical testing.

## 4. Documented restriction on streaming request bodies to external origins

Source: https://developers.cloudflare.com/workers/runtime-apis/request/ and /response/ (dateModified 2026-11-29 / 2026-11-18).

- Workers docs **do not document a restriction** requiring a known length for outgoing request bodies to external (non-Cloudflare) origins. A generic `ReadableStream` may be used as an outbound request body and results in chunked encoding.
- The Streams page encourages streaming to avoid the 128 MB memory limit: "Use the Streams API to avoid buffering large requests or responses in memory. This enables you to parse extremely large request or response bodies within a Worker's 128 MB memory limit."
- **UNVERIFIED:** whether Workers buffers a chunked/unknown-length outbound body before forwarding, or whether it streams it as received. The AGENTS.md flags this as a critical implementation spike: "prove that the provider accepts the Worker-generated multipart stream when the outgoing stream does not have a precomputed Content-Length." This is provider-compatibility, not a documented Workers restriction; confirm via live provider test (Cohere/Groq) outside this research.

## 5. Rate limiting rules availability on the Free plan

Source: https://developers.cloudflare.com/waf/rate-limiting-rules/ (dateModified 2026-08-25), "Availability" table.

> Rate limiting rules allow you to define rate limits for requests matching an expression, and the action to perform when those rate limits are reached... Use rate limiting rules to prevent abuse of your websites and APIs — for example, to protect a login endpoint from brute-force attacks...

Free plan row:
| Feature | Free |
| --- | --- |
| Number of rules | 1 |
| Available fields in rule expression | Path, Verified Bot |
| Counting characteristics | IP |
| Custom counting expression | No |
| Counting periods | 10 s |
| Mitigation timeout periods | 10 s |
| Rate limiting action behavior | Perform action during mitigation period |
| Counting model | Number of requests |
| Cache exclusion | No |

Notes:
- Free allows exactly **1 rule**, expression fields limited to **Path** and **Verified Bot**, counting only by **IP**, fixed **10 s** counting period and **10 s** mitigation timeout, no custom counting expression.
- Caveat from docs: "Rate limiting rules are not designed to allow a precise number of requests to reach your origin server. There may be a delay of up to a few seconds between detecting a request and updating rate counters... excess requests could still reach the origin before Cloudflare enforces a mitigation action." Counters are per-data-center scoped.
- For login brute-force protection on Free: 1 rule can be keyed on IP/path with a 10 s window; not precise, per-datacenter counters, and a Worker-side supplement may be needed. Confirm current field/expression support at rule-creation time since docs note plan/feature differences.

## 6. CORS: preflight handling and "CORS is not authentication"

Source: https://developers.cloudflare.com/workers/examples/cors-header-proxy/ (dateModified 2026-10-08).

The Workers CORS header-proxy example shows the Worker itself handling CORS, including preflight:

> `if (request.method === "OPTIONS") { return handleOptions(request); }` — "Handle CORS preflight requests" — returning `Access-Control-Allow-Origin`, `Access-Control-Allow-Methods`, `Access-Control-Max-Age`, `Access-Control-Allow-Headers`.

This demonstrates that, for Workers, **CORS preflight (OPTIONS) handling is implemented by the Worker code itself**; the docs show no platform-level automatic CORS preflight for a Worker route.

Contrast (Cloudflare One Access, not Workers): "You can configure Cloudflare to respond to the OPTIONS request on your behalf. The OPTIONS request never reaches your origin." That automatic behavior is an Access feature, not a default Workers behavior.

**CORS is not authentication:** The Workers docs do not contain an explicit sentence stating "CORS is not authentication" for Workers. Docs treat CORS as a header-based browser access-control mechanism (e.g. R2 CORS maps to `Access-Control-Allow-Origin` etc.; Cloudflare One CORS is configured alongside `CF_Authorization` cookie auth, treated as separate). Mark as UNVERIFIED for an explicit Workers-doc statement; treat as a security principle to enforce in the Worker (session token = auth; CORS headers = browser policy only).

## UNVERIFIED items

1. `FixedLengthStream` exact error semantics when fewer or more bytes than declared are written (docs only say it "permits only a fixed number of bytes"). Need: workerd/runtime docs or empirical test.
2. Whether Workers buffers a chunked/unknown-length outbound request body to an external origin before forwarding (docs imply streaming; not explicitly confirmed for external origins). Need: runtime docs or live test.
3. Provider acceptance of Worker-generated chunked multipart (no precomputed Content-Length) for Cohere/Groq — this is provider-side, outside Cloudflare docs. Need: live smoke test with credentials.
4. An explicit Workers-doc statement that "CORS is not authentication." Docs show CORS as header-based access control separate from auth, but no verbatim sentence. Need: security review / explicit doc search.

## Summary table

| Claim | Value | Source | Accessed |
| --- | --- | --- | --- |
| CPU time per HTTP request (Free) | 10 ms | https://developers.cloudflare.com/workers/platform/limits/ | 2026-12-04 |
| Memory per isolate | 128 MB | https://developers.cloudflare.com/workers/platform/limits/ | 2026-12-04 |
| Incoming request body max (Free Cloudflare plan) | 100 MB (413 if exceeded) | https://developers.cloudflare.com/workers/platform/limits/ | 2026-12-04 |
| Subrequests per invocation (Free) | 50 | https://developers.cloudflare.com/workers/platform/limits/ | 2026-12-04 |
| Wall-clock duration (HTTP-triggered Worker) | No hard limit while client connected | https://developers.cloudflare.com/workers/platform/limits/ | 2026-12-04 |
| Generic `ReadableStream` as outbound request body | Chunked transfer encoding, no `Content-Length` | https://developers.cloudflare.com/workers/runtime-apis/request/ | 2026-12-04 |
| `FixedLengthStream` (or string/TypedArray) as body | Runtime sets `Content-Length` | https://developers.cloudflare.com/workers/runtime-apis/request/ | 2026-12-04 |
| `FixedLengthStream` availability | Available in Workers runtime (no dedicated doc page) | https://developers.cloudflare.com/workers/runtime-apis/request/ | 2026-12-04 |
| `FixedLengthStream` constructor | `new FixedLengthStream(n)`, write exactly n bytes, `writer.end()` | https://developers.cloudflare.com/workers/runtime-apis/request/ | 2026-12-04 |
| Streaming body to external origin restriction | None documented by Workers docs | https://developers.cloudflare.com/workers/runtime-apis/request/ | 2026-12-04 |
| Rate limiting rules (Free) | 1 rule; fields: Path, Verified Bot; counting: IP; period: 10 s; mitigation: 10 s | https://developers.cloudflare.com/waf/rate-limiting-rules/ | 2026-12-04 |
| CORS preflight handling | Worker implements OPTIONS preflight itself | https://developers.cloudflare.com/workers/examples/cors-header-proxy/ | 2026-12-04 |
| CORS is not authentication | Not explicitly stated in Workers docs (UNVERIFIED) | https://developers.cloudflare.com/workers/examples/cors-header-proxy/ | 2026-12-04 |
