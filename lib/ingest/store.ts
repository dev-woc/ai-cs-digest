import { normalizeUrl } from './normalizeUrl'
import type { IngestedItem } from './types'

/** Minimal shape of the Neon tagged-template client. */
export type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>

export interface StoreResult {
  inserted: number
  duplicates: number
  skipped: number
}

export interface SourceConfig {
  slug: string
  name: string
  kind: string
  url: string
}

export async function isUrlSeen(sql: Sql, url: string): Promise<boolean> {
  const rows = (await sql`SELECT 1 FROM seen_items WHERE url = ${url} LIMIT 1`) as unknown[]
  return rows.length > 0
}

export async function storeItems(
  sql: Sql,
  source: SourceConfig,
  items: IngestedItem[],
): Promise<StoreResult> {
  const srcRows = (await sql`
    INSERT INTO sources (slug, name, kind, url)
    VALUES (${source.slug}, ${source.name}, ${source.kind}, ${source.url})
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, url = EXCLUDED.url, updated_at = now()
    RETURNING id`) as Array<{ id: number | string }>
  const sourceId = srcRows[0].id

  const result: StoreResult = { inserted: 0, duplicates: 0, skipped: 0 }
  for (const item of items) {
    const url = normalizeUrl(item.url)
    if (!url || !item.title) {
      result.skipped++
      continue
    }
    const seen = (await sql`
      INSERT INTO seen_items (source_id, external_id, url)
      VALUES (${sourceId}, ${item.externalId}, ${url})
      ON CONFLICT DO NOTHING
      RETURNING id`) as unknown[]
    if (seen.length === 0) {
      result.duplicates++
      continue
    }
    await sql`
      INSERT INTO raw_items (source_id, external_id, url, title, excerpt, authors, published_at, raw)
      VALUES (${sourceId}, ${item.externalId}, ${url}, ${item.title}, ${item.excerpt},
              ${item.authors}, ${item.publishedAt}, ${JSON.stringify(item.raw ?? null)}::jsonb)
      ON CONFLICT DO NOTHING`
    result.inserted++
  }
  return result
}
