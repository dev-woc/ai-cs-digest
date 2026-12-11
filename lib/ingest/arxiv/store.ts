import type { ArxivEntry } from './parse'

export type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Record<string, unknown>[]>

export async function getOrCreateArxivSource(sql: Sql): Promise<number> {
  await sql`INSERT INTO sources (slug, name, kind, url)
    VALUES ('arxiv', 'arXiv (cs.AI/cs.LG/cs.CL)', 'arxiv', 'http://export.arxiv.org/api/query')
    ON CONFLICT (slug) DO NOTHING`
  const rows = await sql`SELECT id FROM sources WHERE slug = 'arxiv'`
  if (!rows[0]) throw new Error('arxiv source row missing after upsert')
  return Number(rows[0].id)
}

export async function findSeenIds(
  sql: Sql,
  sourceId: number,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await sql`SELECT external_id FROM seen_items
    WHERE source_id = ${sourceId} AND external_id = ANY(${ids})`
  return new Set(rows.map((r) => String(r.external_id)))
}

export function absUrlFor(arxivId: string): string {
  return `https://arxiv.org/abs/${arxivId}`
}

export async function storeEntry(
  sql: Sql,
  sourceId: number,
  entry: ArxivEntry,
): Promise<'inserted' | 'duplicate'> {
  const url = absUrlFor(entry.arxivId)
  const raw = JSON.stringify({
    arxivId: entry.arxivId,
    version: entry.version,
    updated: entry.updated,
    primaryCategory: entry.primaryCategory,
    categories: entry.categories,
    pdfUrl: entry.pdfUrl,
    comment: entry.comment ?? null,
    doi: entry.doi ?? null,
  })
  const rows = await sql`WITH s AS (
      INSERT INTO seen_items (source_id, external_id, url)
      VALUES (${sourceId}, ${entry.arxivId}, ${url})
      ON CONFLICT DO NOTHING
      RETURNING id
    )
    INSERT INTO raw_items (source_id, external_id, url, title, excerpt, authors, published_at, raw)
    SELECT ${sourceId}, ${entry.arxivId}, ${url}, ${entry.title}, ${entry.summary},
      ${entry.authors}, ${entry.published}, ${raw}::jsonb
    WHERE EXISTS (SELECT 1 FROM s)
    ON CONFLICT DO NOTHING
    RETURNING id`
  return rows.length > 0 ? 'inserted' : 'duplicate'
}
