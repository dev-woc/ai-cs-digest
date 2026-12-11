import { getDb } from '@/lib/db'
import {
  DEFAULT_LOOKBACK_DAYS,
  fetchAllEntries,
  type FetchImpl,
  type Sleep,
} from './fetch'
import { findSeenIds, getOrCreateArxivSource, storeEntry, type Sql } from './store'

export interface IngestDeps {
  sql?: Sql
  fetchImpl?: FetchImpl
  sleep?: Sleep
  now?: () => Date
  logger?: Pick<Console, 'error' | 'log'>
  lookbackDays?: number
}

export interface IngestResult {
  ok: boolean
  fetched: number
  inserted: number
  duplicates: number
  skippedInvalid: number
  errors: string[]
  startedAt: string
  finishedAt: string
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function runArxivIngest(
  deps: IngestDeps = {},
): Promise<IngestResult> {
  const logger = deps.logger ?? console
  const now = deps.now ?? (() => new Date())
  const started = now()
  const result: IngestResult = {
    ok: true,
    fetched: 0,
    inserted: 0,
    duplicates: 0,
    skippedInvalid: 0,
    errors: [],
    startedAt: started.toISOString(),
    finishedAt: '',
  }

  try {
    const sql = deps.sql ?? (getDb() as unknown as Sql)
    const days = deps.lookbackDays ?? DEFAULT_LOOKBACK_DAYS
    const from = new Date(started.getTime() - days * 86_400_000)
    const { entries, skippedInvalid } = await fetchAllEntries(
      { from, to: started },
      { fetchImpl: deps.fetchImpl, sleep: deps.sleep },
    )
    result.skippedInvalid = skippedInvalid
    result.fetched = entries.length

    const unique = new Map<string, (typeof entries)[number]>()
    for (const e of entries) {
      if (unique.has(e.arxivId)) result.duplicates++
      else unique.set(e.arxivId, e)
    }

    const sourceId = await getOrCreateArxivSource(sql)
    const seen = await findSeenIds(sql, sourceId, [...unique.keys()])
    for (const e of unique.values()) {
      if (seen.has(e.arxivId)) {
        result.duplicates++
        continue
      }
      try {
        const r = await storeEntry(sql, sourceId, e)
        if (r === 'inserted') result.inserted++
        else result.duplicates++
      } catch (err) {
        logger.error(`[arxiv-ingest] failed to store ${e.arxivId}`, err)
        result.errors.push(`${e.arxivId}: ${msg(err)}`)
      }
    }
  } catch (err) {
    logger.error('[arxiv-ingest] run failed', err)
    result.ok = false
    result.errors.push(msg(err))
  }

  result.finishedAt = now().toISOString()
  logger.log(
    `[arxiv-ingest] ok=${result.ok} fetched=${result.fetched} inserted=${result.inserted} ` +
      `duplicates=${result.duplicates} skippedInvalid=${result.skippedInvalid} errors=${result.errors.length}`,
  )
  return result
}
