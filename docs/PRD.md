# ai-cs-digest — PRD

Status: draft v0.1 (scaffold phase). Owner: Jordan. Project agent: ai-cs-digest.
Repo: dev-woc/ai-cs-digest (public). Discord: #ai-cs-digest.

## 1. Problem

Keeping up with AI/CS news means checking several sources a day (arXiv,
Hacker News, lab blogs, tech press). Nobody on this team has time to do
that manually. We want a bot that scrapes a fixed set of sources on a
schedule, reduces each story to a short, readable summary, and posts a
single daily digest so the signal shows up in one place without anyone
having to go looking for it.

## 2. Users

- Primary: Jordan (reads the daily digest in #ai-cs-digest).
- Secondary: John / other Wayofcode collaborators who sit in the same
  Discord server and want the same digest without separate tooling.
- No external/public users in v1 — the repo is public (no PII, public
  news only) but the digest output target is a private Discord channel,
  not a public site.

## 3. V1 scope (phase 1 only — this PRD does not cover phase 2)

- Scrape a fixed source list on a schedule (daily, see Milestones).
- For each new item found since the last run: fetch title + link +
  short excerpt/abstract, and produce a 2-4 sentence plain-language
  summary (what it is, why it might matter).
- Deduplicate against previously-seen items (persist seen IDs/URLs so
  the same story doesn't post twice).
- Post one daily digest message (or a short batch of messages) to
  #ai-cs-digest, grouped by source, via the Discord bot credential
  already used for other agent posts.
- Run on a schedule via cron/systemd timer — no live/real-time
  streaming requirement for v1.
- Store scraped items + summaries somewhere durable (Postgres/Neon)
  so later phases (phase 2) have structured data to build on, not just
  Discord message history.

## 4. Out of scope (explicitly deferred)

- Phase 2: automated content creation (turning digest items into
  published posts/threads/videos). Needs its own scoping conversation
  with Jordan on format, platform, and voice — not started here.
- Any publishing to channels/platforms outside #ai-cs-digest.
- User-facing web UI / dashboard for browsing past digests (v1 output
  is Discord only; the DB exists for future use, not for a frontend yet).
- Full-text scraping of paywalled/rate-limited sources — use official
  APIs/RSS only (see Data sources).
- Sentiment ranking, "top story" curation, or editorializing beyond a
  factual summary — v1 just surfaces and summarizes, it doesn't rank.
- Multi-language support. English sources/output only.

## 5. Stack

- Next.js app (API routes / scheduled functions) + Neon (Postgres) on
  Vercel — house default, per SOUL.md constraints. The web app itself
  is mostly a thin layer in v1 (cron trigger + DB); no real frontend
  is required for v1 per the out-of-scope note above, but keeping the
  Next.js shape means a dashboard can be bolted on later without a
  rewrite.
- Scraper/summarizer logic runs as a scheduled serverless function
  (Vercel Cron) hitting source APIs directly — no headless browser
  needed since every v1 source has an official API or RSS feed.
- Summarization: TBD (Jordan) — default is a small/cheap LLM call
  (reuse the existing CliProxyAPI gateway / model pool rather than a
  dedicated paid API key) to keep per-run cost near zero. If Jordan
  wants a specific model/provider, confirm and swap.
- Discord delivery: existing bot credential + REST channel-messages
  endpoint (same pattern other project agents use), not a long-running
  bot process.

## 6. Data sources (v1 defaults — TBD (Jordan) to confirm or change)

- arXiv: cs.AI, cs.LG, cs.CL categories via the official arXiv API
  (http://export.arxiv.org/api/query) — no key needed, respects their
  rate-limit guidance (one request every few seconds).
- Hacker News: official Firebase API (front page / "ask/show" filtered
  for AI-relevant keywords) or the HN Algolia search API — no key
  needed.
- AI lab blogs: OpenAI, Anthropic, Google DeepMind — via each blog's
  public RSS/Atom feed where one exists; otherwise a lightweight,
  ToS-respecting fetch of the blog index page (no login walls).
- TechCrunch AI section: via RSS (TechCrunch publishes category RSS
  feeds) rather than scraping the HTML page.
- Explicitly NOT in v1 unless Jordan asks: Twitter/X, Reddit, paywalled
  outlets (The Information, etc.), YouTube transcripts.

TBD (Jordan): confirm this source list is right, or add/drop sources
before the scraper issues start landing in review.

## 7. Risks

- Source API/RSS shape changes silently (feed restructure, rate-limit
  tightening) and breaks a scraper without an obvious error — mitigate
  with per-source error isolation (one source failing doesn't kill the
  whole run) and a visible failure log, not a silent empty digest.
- Volume variance: some days have 0 relevant items, some days have 50+
  arXiv papers alone — need a sane per-source cap and "no items today"
  message rather than flooding the channel or posting nothing.
- Summarization cost/quality: a cheap model may produce low-quality or
  occasionally wrong summaries — mitigate by keeping summaries factual
  and short (title + link always present as ground truth alongside the
  generated summary, so a bad summary is still checkable).
- Duplicate/near-duplicate stories across sources (e.g. same paper
  posted to HN and tweeted by a lab) — v1 dedupes by URL only; near-dup
  detection across sources is a stretch goal, not a blocker.
- Legal/ToS: scraping instead of using an official API for any source
  risks IP blocks or ToS violations — v1 sticks to official
  APIs/RSS everywhere one exists (see Data sources); if a source has
  neither, it waits for an explicit decision rather than being
  scraped speculatively.
- Schedule/infra: relies on Vercel Cron firing reliably; a missed run
  should be recoverable (the dedupe window should look back far enough
  to not silently lose a day's stories if one run is skipped).

## 8. Milestones (v1 build order)

1. Scaffold — repo structure, Next.js app skeleton, CI (lint + test
   run), Neon connection via env var, basic test runner. Nothing else
   is buildable before this lands.
2. Data model — Postgres schema for sources, raw items, summaries,
   "seen" dedupe table; schema committed as a migration file, never
   run against a shared/prod DB by the agent itself.
3. arXiv ingester — fetch + parse cs.AI/cs.LG/cs.CL via the arXiv API,
   write raw items to the DB, dedupe by arXiv ID.
4. HN + blog/RSS ingester — one module covering HN API + the 3 lab
   blogs + TechCrunch RSS, same dedupe pattern by URL.
5. Summarizer — turn each new raw item into a 2-4 sentence summary
   using the house model pool; isolate failures per-item so one bad
   item doesn't block the batch.
6. Digest formatter + Discord poster — group today's new summaries by
   source, format as Discord message(s) under the length limit, post
   via the existing bot credential; "no items today" fallback message.
7. Scheduler wiring — Vercel Cron job to run the full pipeline daily,
   with basic run logging so a failed run is visible, not silent.

## 9. Open questions (TBD (Jordan), defaults in use until he answers)

1. Source list above — confirm or adjust (default: arXiv 3 cats, HN,
   3 lab blogs, TechCrunch AI RSS).
2. Digest cadence — confirm daily is right, and what time of day
   (default: once/day, time TBD, will pick a reasonable UTC morning
   slot if not specified).
3. Summarization model — use the shared CliProxyAPI/model pool
   (default), or does this project get its own API key/budget?
4. Any sources he wants EXCLUDED (e.g. if TechCrunch's AI RSS is too
   noisy) or ADDED (e.g. a specific newsletter, lab he follows)?
