# ai-cs-digest

AI/CS news scraper + daily digest bot.

Scrapes arXiv (cs.AI/cs.LG/cs.CL), Hacker News, a handful of AI lab
blogs (OpenAI/Anthropic/Google DeepMind), and the TechCrunch AI RSS
feed; reduces each new story into a short summary; posts one daily
digest to Discord (#ai-cs-digest).

Status: scaffold phase, no application code yet. See `docs/PRD.md`
for full scope, data sources, stack decisions, and open questions
still awaiting Jordan's sign-off.

Phase 2 (automated content creation from digest items) is explicitly
deferred — not part of this repo's v1 and not started until its own
scoping conversation happens.

Stack: Next.js + Neon (Postgres) on Vercel. Scheduled via Vercel Cron.

## Status

- [x] Repo + profile created
- [x] PRD drafted (docs/PRD.md)
- [x] Scaffold (Next.js app, CI, test runner) — see Linear team WAY
- [x] Data model — SQL migrations in `db/migrations/` (applied manually)
- [x] Ingesters (arXiv, HN/blogs/TechCrunch)
- [x] Summarizer
- [x] Digest formatter + Discord poster
- [ ] Scheduler

## Local dev

- Node >= 24.15
- `npm install`
- `cp .env.example .env.local` and fill in your own Neon `DATABASE_URL` (plus the
  summarizer and digest vars below, if you're running those)
- `npm run dev` (http://localhost:3000)
- `npm run lint`
- `npm test`

## arXiv ingester

`runArxivIngest()` (`lib/ingest/arxiv`) pulls cs.AI / cs.LG / cs.CL papers from
the official API (`http://export.arxiv.org/api/query`) over a 7-day lookback
window, sorted by submission date, and stores them in `raw_items`.

- Rate limits: requests are sequential with >= 3s between them
  (https://info.arxiv.org/help/api/tou.html); at most 500 results per run
  (5 pages of 100).
- Dedupe: by versionless arXiv ID via `seen_items`; re-runs and overlapping
  windows insert nothing twice.
- Failures are logged and returned as `ok: false` with `errors`.
- No scheduler wiring yet (WAY-111).

## Summarizer

`runSummarize()` (`lib/summarize`) turns each unsummarized `raw_items` row into a
2-4 sentence summary via the house model pool (the CliProxyAPI gateway), stores
it in `summaries`, and isolates failures per item so one bad item can't block the
batch. Items are taken from both ingesters. See
[`lib/summarize/README.md`](lib/summarize/README.md) for the full contract.

Env vars (see `.env.example`): `SUMMARIZER_BASE_URL` (default
`http://127.0.0.1:8317`), `SUMMARIZER_API_KEY` (required; a deployment secret —
no key is ever committed to this repo), `SUMMARIZER_MODELS` (comma-separated,
cheapest first), `SUMMARIZER_MAX_MODEL_ATTEMPTS` (default 2), `SUMMARIZE_LIMIT`
(default 50).

- Library only — no API route, no scheduler wiring yet (WAY-111).
- Every stored summary carries its source title and link, copied from
  `raw_items` at insert time as ground truth, never from the model
  (`db/migrations/0002_summary_provenance.sql`).
- A response that isn't 2-4 sentences, or that cites a URL other than its own
  source, is rejected and the next model in the pool is tried.

## Digest

`runDigest()` (`lib/digest`) groups today's unposted summaries by source, formats
them into one or more Discord messages under the length limit, verifies the
destination channel, posts to `#ai-cs-digest`, and marks each item posted. An
empty day posts a single "no items" message. See
[`lib/digest/README.md`](lib/digest/README.md) for the full contract.

Env vars (see `.env.example`): `DISCORD_BOT_TOKEN` (required; a deployment
secret — never logged, never in an error or result), `DISCORD_CHANNEL_ID`
(required; the only channel id the codebase knows), `DISCORD_CHANNEL_NAME`
(default `ai-cs-digest`), `DIGEST_MAX_CHARS` (default 1900, against Discord's
2000 cap), `DIGEST_LOOKBACK_HOURS` (default 24), `DIGEST_MAX_ITEMS` (default
100).

- Library only — **no API route, no cron, no Vercel config**; scheduling is
  WAY-111.
- Grouping order is arXiv, Hacker News, Blogs (OpenAI/Anthropic/DeepMind),
  TechCrunch, then any other source under its own heading. Nothing is dropped.
- Mentions are suppressed (`allowed_mentions: { parse: [] }`) because titles and
  summaries come from scraped content.
- The run refuses to post unless `DISCORD_CHANNEL_ID` resolves to
  `DISCORD_CHANNEL_NAME`, so a wrong id fails closed.
- A failed run is reported (`ok: false`) and never sends the "no items" message,
  so a broken run can't look like a quiet day.
- `runDigest({ dryRun: true })` formats without posting, for review.

## Contributing

Public repo, no PII — this project only ever touches public news
content. DB change scripts are committed as files and reviewed, never
run directly against a shared/prod database by automation. No API
keys or tokens committed to the repo.
