/**
 * Persistence for summaries.
 *
 * Its own `Sql` type so callers can inject a fake in tests, mirroring
 * `lib/ingest/arxiv/store.ts`.
 */

export type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Record<string, unknown>[]>

export interface UnsummarizedItem {
  id: number
  title: string
  url: string
  excerpt: string | null
  source_slug: string
}

export interface SummaryInsert {
  /** `raw_items.id` of the summarized item. */
  rawItemId: number
  /** Validated model output. */
  summary: string
  /** The pool model id that was *requested* (not the response's `model` field). */
  model: string
  /** Copied from `raw_items.title` — ground truth, never model output. */
  sourceTitle: string
  /** Copied from `raw_items.url` — ground truth, never model output. */
  sourceUrl: string
}

/**
 * Picks raw items that have no summary from any model in the current pool.
 *
 * One query over `raw_items` with no `kind`/`slug` filter, so items from every
 * ingester (arXiv and HN/blogs/TechCrunch) are covered.
 */
export async function selectUnsummarized(
  sql: Sql,
  models: string[],
  limit: number,
): Promise<UnsummarizedItem[]> {
  if (models.length === 0 || limit < 1) return []
  const rows = await sql`
    SELECT r.id, r.title, r.url, r.excerpt, s.slug AS source_slug
    FROM raw_items r
    JOIN sources s ON s.id = r.source_id
    LEFT JOIN summaries m ON m.raw_item_id = r.id AND m.model = ANY(${models})
    WHERE m.id IS NULL
    ORDER BY r.fetched_at DESC
    LIMIT ${limit}`
  return rows.map((r) => ({
    id: Number(r.id),
    title: String(r.title),
    url: String(r.url),
    excerpt: r.excerpt === null || r.excerpt === undefined ? null : String(r.excerpt),
    source_slug: String(r.source_slug),
  }))
}

export interface InsertResult {
  inserted: boolean
}

/**
 * Inserts one summary. `source_title`/`source_url` are always taken from the
 * `raw_items` row by the caller — never from the model. `ON CONFLICT DO NOTHING`
 * on `(raw_item_id, model)` makes re-runs (and concurrent runs) idempotent.
 */
export async function insertSummary(
  sql: Sql,
  row: SummaryInsert,
): Promise<InsertResult> {
  const rows = await sql`
    INSERT INTO summaries (raw_item_id, summary, model, source_title, source_url)
    VALUES (${row.rawItemId}, ${row.summary}, ${row.model}, ${row.sourceTitle}, ${row.sourceUrl})
    ON CONFLICT (raw_item_id, model) DO NOTHING
    RETURNING id`
  return { inserted: rows.length > 0 }
}
