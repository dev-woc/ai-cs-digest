import { parseArxivFeed, type ArxivEntry, type ParsedFeed } from './parse'

// Limits per https://info.arxiv.org/help/api/tou.html (one request / 3s, one connection)
// and https://info.arxiv.org/help/api/user-manual.html (max_results <= 2000 per slice).
export const ARXIV_API_URL = 'http://export.arxiv.org/api/query'
export const ARXIV_MIN_INTERVAL_MS = 3100
export const PAGE_SIZE = 100
export const MAX_RESULTS_PER_RUN = 500
export const DEFAULT_LOOKBACK_DAYS = 7
const USER_AGENT = 'ai-cs-digest/0.1'
const TIMEOUT_MS = 30_000

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>
export type Sleep = (ms: number) => Promise<void>

export interface FetchDeps {
  fetchImpl?: FetchImpl
  sleep?: Sleep
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}`
  )
}

export function buildQueryUrl(opts: {
  start: number
  maxResults: number
  from: Date
  to: Date
}): string {
  const params = new URLSearchParams({
    search_query: `(cat:cs.AI OR cat:cs.LG OR cat:cs.CL) AND submittedDate:[${stamp(opts.from)} TO ${stamp(opts.to)}]`,
    sortBy: 'submittedDate',
    sortOrder: 'descending',
    start: String(opts.start),
    max_results: String(opts.maxResults),
  })
  return `${ARXIV_API_URL}?${params.toString()}`
}

export async function fetchPage(
  url: string,
  deps: FetchDeps = {},
): Promise<ParsedFeed> {
  const f: FetchImpl = deps.fetchImpl ?? ((u, i) => fetch(u, i))
  const res = await f(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!res.ok) {
    const err = new Error(`arXiv API HTTP ${res.status}`) as Error & {
      status?: number
    }
    err.status = res.status
    throw err
  }
  return parseArxivFeed(await res.text())
}

function isRetryable(err: unknown): boolean {
  const status = (err as { status?: number })?.status
  if (typeof status === 'number') return status >= 500
  // API-level error feeds are not retried; network errors are.
  return !(err instanceof Error && err.name === 'ArxivApiError')
}

export interface FetchAllResult {
  entries: ArxivEntry[]
  skippedInvalid: number
  requests: number
}

/** Sequentially paginates, waiting >= ARXIV_MIN_INTERVAL_MS between requests. */
export async function fetchAllEntries(
  opts: { from: Date; to: Date },
  deps: FetchDeps = {},
): Promise<FetchAllResult> {
  const sleep: Sleep =
    deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
  const entries: ArxivEntry[] = []
  let skippedInvalid = 0
  let requests = 0
  let start = 0

  while (start < MAX_RESULTS_PER_RUN) {
    const url = buildQueryUrl({
      start,
      maxResults: Math.min(PAGE_SIZE, MAX_RESULTS_PER_RUN - start),
      from: opts.from,
      to: opts.to,
    })
    if (requests > 0) await sleep(ARXIV_MIN_INTERVAL_MS)
    requests++
    let page: ParsedFeed
    try {
      page = await fetchPage(url, deps)
    } catch (err) {
      if (!isRetryable(err)) throw err
      await sleep(ARXIV_MIN_INTERVAL_MS)
      requests++
      page = await fetchPage(url, deps)
    }
    entries.push(...page.entries)
    skippedInvalid += page.skippedInvalid
    const got = page.entries.length + page.skippedInvalid
    start += got
    if (got === 0 || start >= page.totalResults) break
  }
  return { entries, skippedInvalid, requests }
}
