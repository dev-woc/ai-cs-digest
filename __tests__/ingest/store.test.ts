import { describe, expect, it } from 'vitest'
import { isUrlSeen, storeItems, type Sql } from '@/lib/ingest/store'
import type { IngestedItem } from '@/lib/ingest/types'

const item = (url: string, title = 'T'): IngestedItem => ({
  externalId: 'e1',
  url,
  title,
  excerpt: null,
  authors: null,
  publishedAt: null,
  raw: { a: 1 },
})

const src = { slug: 's', name: 'S', kind: 'rss', url: 'https://fixture.test/feed' }

function recorder(seenRows: unknown[][]) {
  const queries: Array<{ text: string; values: unknown[] }> = []
  let seenIdx = 0
  const sql: Sql = async (strings, ...values) => {
    const text = strings.join('?')
    queries.push({ text, values })
    if (text.includes('INTO sources')) return [{ id: 7 }]
    if (text.includes('INTO seen_items')) return seenRows[seenIdx++] ?? []
    return []
  }
  return { sql, queries }
}

describe('storeItems', () => {
  it('inserts raw_items only after seen_items returns a row, with normalized url', async () => {
    const { sql, queries } = recorder([[{ id: 1 }]])
    const r = await storeItems(sql, src, [item('http://Fixture.test/x/?utm_source=a')])
    expect(r).toEqual({ inserted: 1, duplicates: 0, skipped: 0 })
    const raw = queries.find((q) => q.text.includes('INTO raw_items'))!
    expect(raw.values).toContain('https://fixture.test/x')
  })

  it('does not insert raw_items on seen_items conflict', async () => {
    const { sql, queries } = recorder([[]])
    const r = await storeItems(sql, src, [item('https://fixture.test/dup')])
    expect(r).toEqual({ inserted: 0, duplicates: 1, skipped: 0 })
    expect(queries.some((q) => q.text.includes('INTO raw_items'))).toBe(false)
  })

  it('skips items with invalid url or no title', async () => {
    const { sql, queries } = recorder([])
    const r = await storeItems(sql, src, [item('nope'), item('https://fixture.test/y', '')])
    expect(r.skipped).toBe(2)
    expect(queries.some((q) => q.text.includes('INTO seen_items'))).toBe(false)
  })

  it('isUrlSeen reflects rows', async () => {
    expect(await isUrlSeen((async () => [{ '?column?': 1 }]) as Sql, 'u')).toBe(true)
    expect(await isUrlSeen((async () => []) as Sql, 'u')).toBe(false)
  })
})
