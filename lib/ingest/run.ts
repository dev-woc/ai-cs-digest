import { getDb } from '../db'
import { SOURCES } from './sources'
import { isUrlSeen, storeItems, type Sql } from './store'
import type { FetchFn, SourceDef } from './types'

export interface SourceResult {
  slug: string
  ok: boolean
  fetched: number
  inserted: number
  duplicates: number
  skipped: number
  error?: string
}

export interface RunOptions {
  sql?: Sql
  fetchFn?: FetchFn
  sources?: SourceDef[]
  now?: Date
}

function failure(slug: string, error: string): SourceResult {
  return { slug, ok: false, fetched: 0, inserted: 0, duplicates: 0, skipped: 0, error }
}

export async function runIngest(opts: RunOptions = {}): Promise<SourceResult[]> {
  const sources = opts.sources ?? SOURCES
  const fetchFn = opts.fetchFn ?? fetch
  let sql: Sql
  try {
    sql = opts.sql ?? (getDb() as unknown as Sql)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    console.error('ingest: database unavailable:', error)
    return sources.map((s) => failure(s.slug, error))
  }

  const settled = await Promise.allSettled(
    sources.map(async (source): Promise<SourceResult> => {
      try {
        const items = await source.fetchItems(fetchFn, {
          now: opts.now,
          isSeen: (url) => isUrlSeen(sql, url),
        })
        const stored = await storeItems(sql, source, items)
        return { slug: source.slug, ok: true, fetched: items.length, ...stored }
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        console.error(`ingest: source ${source.slug} failed:`, error)
        return failure(source.slug, error)
      }
    }),
  )
  return settled.map((r, i) =>
    r.status === 'fulfilled' ? r.value : failure(sources[i].slug, String(r.reason)),
  )
}
