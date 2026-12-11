# Ingest

`runIngest()` (`run.ts`) fetches every source in `sources/index.ts` independently
(`Promise.allSettled`; one source failing never affects the others) and stores items.
No cron/API route exists yet (WAY-111).

## Sources

| slug | kind | URL |
| --- | --- | --- |
| `hn` | hn | https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=100 (title must match an AI keyword regex) |
| `openai` | rss | https://openai.com/news/rss.xml |
| `deepmind` | rss | https://deepmind.google/blog/rss.xml |
| `techcrunch` | rss | https://techcrunch.com/category/artificial-intelligence/feed/ |
| `anthropic` | rss | https://www.anthropic.com/sitemap.xml (no feed; see below) |

## Anthropic: sitemap approach

Anthropic publishes no RSS/Atom feed (`/news/rss.xml` returns 404). Per PRD §6 we use a
lightweight, ToS-respecting fetch: read `sitemap.xml` (advertised in robots.txt), keep
`/news/<slug>` entries with a `lastmod` in the last 7 days (max 10 per run; entries without
`lastmod`, and `/news/announcements` / `/news/models`, are index pages and skipped), skip URLs
already in `seen_items`, and fetch each new article once for its title (`og:title` or `<title>`),
excerpt, and published time (`article:published_time` / JSON-LD, else null; `lastmod` is never
used as a publish date). No third-party mirrors. To drop it, remove `anthropic` from `SOURCES`.

## Dedupe rules

- URLs are normalized (`normalizeUrl.ts`): https, no fragment, no `utm_*`/`fbclid`/`gclid`/`ref`,
  sorted params, no trailing slash.
- Items without a title or a valid URL are skipped; nothing is synthesized.
- Insert into `seen_items` first (`ON CONFLICT DO NOTHING`, covering both the URL and
  source+external_id unique indexes); `raw_items` is inserted only if that insert returned a row.
