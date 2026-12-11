# Summarizer

`runSummarize()` (`run.ts`) turns unsummarized rows in `raw_items` into 2–4
sentence summaries stored in `summaries`. It is library-only: **no API route and
no cron scheduling here** — pipeline wiring is WAY-111.

```
import { runSummarize } from '@/lib/summarize'
const result = await runSummarize()   // { ok, considered, summarized, failed, ... }
```

## Environment

Read at call time (`getSummarizerConfig`), never at module scope, so `next build`
works with no env vars set.

| Var | Default | Notes |
| --- | --- | --- |
| `SUMMARIZER_BASE_URL` | `http://127.0.0.1:8317` | House gateway (CliProxyAPI). A URL, not a secret. |
| `SUMMARIZER_API_KEY` | **required, none** | Gateway client key. Deployment secret: never logged, never committed. |
| `SUMMARIZER_MODELS` | `qwen2.5:3b-instruct,qwen2.5:14b-instruct-q4_K_M` | Comma-separated ordered pool, cheapest first (PRD §5). |
| `SUMMARIZER_MAX_MODEL_ATTEMPTS` | `2` | Max model calls per item. |
| `SUMMARIZE_LIMIT` | `50` | Max raw items per run. |

Missing `SUMMARIZER_API_KEY` throws before any request is made.

**No API keys live in this repo.** `SUMMARIZER_API_KEY` is supplied by the
deployment environment (or a local `.env.local`). `env.example` holds a
placeholder only.

## Gateway contract

The house model pool is the local CliProxyAPI gateway
([docs](https://help.router-for.me/configuration/basic.html),
[OpenAI compatibility](https://help.router-for.me/configuration/provider/openai-compatibility.html)):

- `POST {SUMMARIZER_BASE_URL}/v1/chat/completions`
- Header `Authorization: Bearer <client key>` (`access.api-keys` in the gateway
  config — *client* keys, not upstream provider keys)
- Body `{"model": <pool id>, "max_tokens": 400, "temperature": 0.2, "messages": [...]}`
- Response `data.choices[0].message.content` → the summary text

Requests time out after 30s (`AbortSignal.timeout`). A non-2xx response throws
`HTTP <status> from <url>` — the key is never included in an error or a log line.

## Pool and fallback

The pool is ordered cheapest-first. For each item the run tries models in order,
up to `SUMMARIZER_MAX_MODEL_ATTEMPTS`. The first response that *validates* wins;
a model that errors or produces invalid text falls through to the next one.

The stored `model` column is the **requested pool id**, not the response's
`model` field, so `UNIQUE (raw_item_id, model)` stays deterministic across runs.

## Validation (anti-fabrication)

Before anything is stored, `validateSummary` rejects a response that is:

- empty or whitespace-only,
- not 2–4 sentences,
- longer than 1200 characters,
- citing any URL other than the item's own source URL.

The prompt is built from the item's `title`, `url` and `excerpt` only — no other
raw row field is sent. Excerpts are truncated to 1000 chars. Items with a `null`
excerpt (Hacker News; see `lib/ingest/sources/hn.ts`) get an explicit
"no excerpt was provided — do not add details that are not in the title"
instruction instead.

## Provenance

`summaries.source_title` / `source_url` (migration
`0002_summary_provenance.sql`) are copied from the `raw_items` row at insert
time. They are ground truth, **never** model output, so every stored summary can
be checked against what it claims to describe. `summaries.raw_item_id` is the
authoritative link.

## Failure semantics

Per-item isolation: a failing item is logged and skipped, and the batch
continues. It has no `summaries` row afterwards, so the next run selects it
again — that is the retry path, bounded by `SUMMARIZE_LIMIT` so a bad item can
never block the batch.

`runSummarize` returns `{ ok, considered, summarized, skipped, failed, errors,
items, startedAt, finishedAt }` and logs one summary line. `ok` is false only
when the run itself failed (bad config, database unavailable).

## Selection and idempotency

One query over `raw_items JOIN sources` with a `LEFT JOIN summaries ... AND
model = ANY(pool)` and `WHERE m.id IS NULL`, newest `fetched_at` first, `LIMIT
SUMMARIZE_LIMIT`. There is **no kind/slug filter**, so both ingesters (arXiv and
HN/blogs/TechCrunch) are covered.

Inserts use `ON CONFLICT (raw_item_id, model) DO NOTHING`, so a re-run — or a
concurrent run — never duplicates a summary that already exists.
