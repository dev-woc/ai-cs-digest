/**
 * Selection and posted-marking for the digest.
 *
 * Its own `Sql` type so callers can inject a fake in tests, mirroring
 * `lib/summarize/store.ts`.
 *
 * ## What "today" means
 *
 * The window is `summaries.created_at >= now() - DIGEST_LOOKBACK_HOURS`
 * (default 24h) — a relative window, not a calendar day and not a timezone
 * calculation. That makes it robust to a skipped run (PRD §7: "a missed run
 * should be recoverable"): a run that lands late still covers everything the
 * missed one would have, because the window reaches back 24h rather than being
 * clipped to a UTC date boundary. Widening or changing the window is WAY-111's
 * concern; this module only reads it from config.
 *
 * "Already posted" is `seen_items.posted_at IS NOT NULL`. That column is part of
 * the original schema (`db/migrations/0001_initial_schema.sql`: "set when the
 * item goes out in a digest, so re-posting can be blocked") — **no migration is
 * needed for this task**.
 */

export type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Record<string, unknown>[]>

export interface DigestRow {
  /** `summaries.id` of the selected summary. */
  id: number
  summary: string
  /** Copied from `raw_items.title` at insert time — ground truth. */
  sourceTitle: string
  /** Copied from `raw_items.url` at insert time — ground truth. */
  sourceUrl: string
  createdAt: Date
  sourceSlug: string
}

export interface SelectDigestOptions {
  /** Lower bound on `summaries.created_at`. */
  since: Date
  /** Upper bound on rows returned. */
  limit: number
}

/**
 * Picks summarized items inside the window that have not gone out in a digest
 * yet, oldest first.
 *
 * `seen_items.url` is globally unique (`seen_items_url_key`), so the join is
 * 1:1; a raw item with no `seen_items` row at all still counts as unposted,
 * because `si.posted_at IS NULL` is true when the joined row is NULL.
 *
 * One row per `(raw_item_id, model)` summary, deliberately: de-duplicating the
 * same story across pool models is `dedupeByUrl`'s job in `format.ts`, so this
 * query stays a plain selection and never silently hides a row.
 */
export async function selectDigestItems(
  sql: Sql,
  opts: SelectDigestOptions,
): Promise<DigestRow[]> {
  const { since, limit } = opts
  if (limit < 1) return []
  const rows = await sql`
    SELECT s.id, s.summary, s.source_title, s.source_url, s.created_at,
           src.slug AS source_slug
    FROM summaries s
    JOIN raw_items r ON r.id = s.raw_item_id
    JOIN sources src ON src.id = r.source_id
    LEFT JOIN seen_items si ON si.url = r.url
    WHERE s.created_at >= ${since}
      AND (si.posted_at IS NULL)
    ORDER BY s.created_at ASC, s.id ASC
    LIMIT ${limit}`
  return rows.map((r) => ({
    id: Number(r.id),
    summary: String(r.summary),
    sourceTitle: String(r.source_title),
    sourceUrl: String(r.source_url),
    createdAt: new Date(r.created_at as string | number | Date),
    sourceSlug: String(r.source_slug),
  }))
}

export interface MarkPostedResult {
  /** Rows whose `posted_at` this call actually set. */
  marked: number
}

/**
 * Marks the given URLs as posted. `WHERE posted_at IS NULL` keeps this
 * idempotent: a URL that already went out is never re-stamped, so a re-run (or a
 * concurrent one) can't rewrite the timestamp of an earlier post.
 */
export async function markPosted(
  sql: Sql,
  urls: string[],
  at: Date,
): Promise<MarkPostedResult> {
  const unique = [...new Set(urls.filter((u) => u.trim() !== ''))]
  if (unique.length === 0) return { marked: 0 }
  const rows = await sql`
    UPDATE seen_items
    SET posted_at = ${at}
    WHERE url = ANY(${unique})
      AND posted_at IS NULL
    RETURNING id`
  return { marked: rows.length }
}
