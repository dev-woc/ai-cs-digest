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
- [ ] Ingesters (arXiv, HN/blogs/TechCrunch)
- [ ] Summarizer
- [ ] Digest formatter + Discord poster
- [ ] Scheduler

## Local dev

- Node >= 24.15
- `npm install`
- `cp .env.example .env.local` and fill in your own Neon `DATABASE_URL`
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

## Contributing

Public repo, no PII — this project only ever touches public news
content. DB change scripts are committed as files and reviewed, never
run directly against a shared/prod database by automation. No API
keys or tokens committed to the repo.
