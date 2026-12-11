# Digest formatter + Discord poster

`runDigest()` (`run.ts`) groups today's unposted summaries, formats them into one
or more Discord messages, checks the destination channel, posts them to
`#ai-cs-digest` over the REST API, and marks what went out. It is library-only:
**no API route, no cron job and no Vercel config here** — pipeline scheduling is
WAY-111, deliberately left pending so this module can't contradict that decision.

```
import { runDigest } from '@/lib/digest'
const result = await runDigest()                  // { ok, posted, messages, ... }
const preview = await runDigest({ dryRun: true }) // formats only; nothing sent
```

## Environment

Read at call time (`getDigestConfig`), never at module scope, so `next build`
works with no env vars set.

| Var | Default | Notes |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | **required, none** | Bot token. Deployment secret: never logged, never committed, never in an error or a result. |
| `DISCORD_CHANNEL_ID` | **required, none** | Target channel snowflake. The **only** channel id the codebase knows. |
| `DISCORD_CHANNEL_NAME` | `ai-cs-digest` | Expected name; the run refuses to post unless the id resolves to it. |
| `DIGEST_MAX_CHARS` | `1900` | Per-message budget, clamped to `1..2000`. |
| `DIGEST_LOOKBACK_HOURS` | `24` | "Today" window, measured back from run time. |
| `DIGEST_MAX_ITEMS` | `100` | Max summaries considered per run. |

Missing either required var throws before any request is made. `env.example`
holds placeholders only — no token or channel id is ever committed.

## Discord REST contract

Base `https://discord.com/api/v10` (the unversioned base is
`https://discord.com/api`; the available versions are 10 and 9).

- `GET /channels/{channel.id}` — used only to verify the destination.
- `POST /channels/{channel.id}/messages` — body `{ content, allowed_mentions }`.
- Header `Authorization: Bot <token>` — the docs specify
  `Authorization: TOKEN_TYPE TOKEN`, and for a bot the type is literally `Bot`.
- Header `User-Agent: DiscordBot (https://github.com/dev-woc/ai-cs-digest, 0.1)` —
  the docs require the `DiscordBot ($url, $versionNumber)` shape and warn that
  requests without a valid UA "may be blocked and return a Cloudflare error".
  Note this is deliberately *not* the `USER_AGENT` in `lib/ingest/types.ts`,
  which is shaped for feed servers rather than Discord.
- Header `Content-Type: application/json` — required; without it Discord answers
  `50035` "Invalid form body".
- Requests time out after 15s (`AbortSignal.timeout`).

Sources: [resources/message](https://docs.discord.com/developers/resources/message),
[resources/channel](https://docs.discord.com/developers/resources/channel),
[reference](https://docs.discord.com/developers/reference),
[topics/rate-limits](https://docs.discord.com/developers/topics/rate-limits).

## Mentions are suppressed

Every POST carries `allowed_mentions: { parse: [] }`. Titles and summaries come
from scraped third-party content, so an `@everyone` or `<@&role>` inside one must
never ping the server. No mention in the digest is ever intended, so blanket
suppression is the only safe setting. The text itself is passed through verbatim
(suppression is what stops the ping, not string rewriting, which would corrupt
quoted content).

## Length limits and conservative counting

Discord caps `content` at **2000 characters** and does not document *how* it
counts them (code points vs UTF-16 code units vs grapheme clusters). This module
therefore:

- counts with `String.length` (UTF-16 code units), which is `>=` the code-point
  count for any astral character, so it can only ever under-fill a message;
- defaults the per-message budget to 1900, i.e. 100 characters of headroom below
  the hard cap;
- reserves `HEADER_RESERVE` (80) characters in every message so the
  `… (part i/N)` pass can never push one over its budget;
- asserts every emitted message is within budget and **throws before any post**
  if not, rather than letting Discord 400 mid-batch;
- rejects `content.length > 2000` client-side in `post.ts`, before a request.

## Message formatting

Only `**Label**` headings, plain text lines and bare URLs. Discord's Message
Formatting page enumerates mentions/emoji/timestamps only, so `#` headings and
the `<https://url>` embed-suppression wrapper are *not* documented — neither is
used, and every line still reads correctly if no markdown renders at all.

Every message opens with a date heading, `**AI/CS digest — YYYY-MM-DD**` (UTC),
and — only when the digest needs more than one message — a `… (part i/N)` line.
Both are charged against `HEADER_RESERVE` at pack time, so neither can push a
message over budget.

Each item is exactly three lines — title, URL, summary — under a group heading,
in this fixed order:

1. **arXiv**
2. **Hacker News**
3. **Blogs** (`openai`, `anthropic`, `deepmind`)
4. **TechCrunch**

Any other slug gets its own group, labelled with the slug, appended after those
in alphabetical order. **No item is ever dropped or relabelled into a group it
isn't in.** A heading is emitted only once, on the first item of its group.

Titles are truncated to 200 characters with a trailing `…`; summaries are already
bounded by `MAX_SUMMARY_CHARS` (1200) from `lib/summarize/prompt.ts`. Truncation
only — text is never invented, reworded, reordered or back-filled.

A block too large for one message is split at whitespace boundaries into
continuation pieces. Splitting never removes characters — a long line is spread
across messages, not cut short.

### De-duplication

`summaries` is `UNIQUE (raw_item_id, model)`, so one story can appear once per
pool model. `dedupeByUrl` keeps the earliest `created_at` (ties broken by the
lowest `summaries.id`) per `source_url`. This is a real hazard, not a
hypothetical one.

## Selection

```sql
SELECT s.id, s.summary, s.source_title, s.source_url, s.created_at, src.slug
FROM summaries s
JOIN raw_items r ON r.id = s.raw_item_id
JOIN sources src ON src.id = r.source_id
LEFT JOIN seen_items si ON si.url = r.url
WHERE s.created_at >= $since AND (si.posted_at IS NULL)
ORDER BY s.created_at ASC, s.id ASC
LIMIT $limit
```

`seen_items.url` is globally unique (`seen_items_url_key`), so the join is 1:1; a
raw item with no `seen_items` row still counts as unposted, because
`si.posted_at IS NULL` is true when the joined row is NULL.

"Today" is `summaries.created_at >= now() - DIGEST_LOOKBACK_HOURS`, a relative
window rather than a calendar day or a timezone calculation. That makes it robust
to a skipped run (PRD §7: "a missed run should be recoverable") — a late run
still covers everything the missed one would have. Widening it is WAY-111's
concern.

Provenance is read from the `summaries` columns copied at insert time
(`0002_summary_provenance.sql`), never by joining `raw_items` for a title.

## Posting and idempotency

`markPosted` runs `UPDATE seen_items SET posted_at = $at WHERE url = ANY($urls)
AND posted_at IS NULL`, per successfully sent message. `posted_at` is part of the
original schema ("set when the item goes out in a digest, so re-posting can be
blocked") — **no migration was needed for this feature**.

- Messages go out **sequentially** (polite to a shared rate limit, and the logs
  stay readable in channel order).
- Each message's URLs are marked posted **immediately after that message
  succeeds**, so a mid-batch failure leaves at most one message un-marked —
  bounded duplicate risk instead of a whole-digest re-post.
- `WHERE posted_at IS NULL` makes the update idempotent: an already-posted URL is
  never re-stamped, so a re-run (or a concurrent one) cannot rewrite an earlier
  post's timestamp.
- An item split across several messages is attributed to the message carrying its
  **end**, so it is only marked once all of its text has gone out.

## Channel guard

Before anything is posted, `GET /channels/{DISCORD_CHANNEL_ID}` resolves the
channel and the run refuses unless `channel.name === DISCORD_CHANNEL_NAME`
(default `ai-cs-digest`). `DISCORD_CHANNEL_ID` is nowhere in this repo — prod
channel ids aren't public — so the id must come from env, and this guard makes a
wrong or stale id fail closed rather than post into someone else's channel. The
guard runs before the fallback message too.

## Failure semantics

The PRD requires "a visible failure log, not a silent empty digest".

| Situation | Result |
| --- | --- |
| Config or DB unusable | `ok: false`, **nothing** posted — in particular the fallback is *not* sent, so a failed run never looks like an empty day. |
| Zero rows selected | Exactly one `NO_ITEMS_MESSAGE`; nothing marked posted; no item synthesised from anything else. |
| Channel name mismatch | `ok: false`, zero POSTs. |
| A post fails | Batch stops, `ok: false`, `errors` recorded, **no fallback**. |
| Retryable status (`429`, `5xx`) | Retried up to 3 attempts via an injectable `sleep`. |

Rate limits are read from the response — the `retry_after` seconds in the 429
body, falling back to the `Retry-After` header — and **never hardcoded**; Discord
states limits vary and "should not be hard coded into your app". Nothing is
logged or thrown except the HTTP status and endpoint: the token appears in no
log line, error or returned field.

`runDigest` returns `{ ok, posted, messages, itemCount, truncatedCount,
markedPosted, errors, startedAt, finishedAt }` and logs one summary line
(`[digest] ok=… items=… messages=… posted=… errors=…`).

## Dry run

`runDigest({ dryRun: true })` returns the formatted messages with **no** channel
lookup, no POST and no `markPosted`. That is the human review path: read exactly
what would go out before it does.
