export interface IngestedItem {
  externalId: string | null
  url: string
  title: string
  excerpt: string | null
  authors: string[] | null
  publishedAt: Date | null
  raw: unknown
}

export type FetchFn = typeof fetch

export interface FetchOptions {
  /** Returns true if the (normalized) URL is already in seen_items. */
  isSeen?: (url: string) => Promise<boolean>
  now?: Date
}

export interface SourceDef {
  slug: string
  name: string
  kind: 'hn' | 'rss'
  url: string
  fetchItems(fetchFn: FetchFn, opts?: FetchOptions): Promise<IngestedItem[]>
}

export const USER_AGENT =
  'ai-cs-digest/0.1 (+https://github.com/dev-woc/ai-cs-digest)'

export async function fetchText(fetchFn: FetchFn, url: string): Promise<string> {
  const res = await fetchFn(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`)
  }
  return res.text()
}
