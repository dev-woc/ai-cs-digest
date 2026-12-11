import { describe, expect, it } from 'vitest'
import { markPosted, selectDigestItems, type Sql } from '@/lib/digest/store'

const SINCE = new Date('2026-12-10T09:00:00.000Z')
const AT = new Date('2026-12-11T09:00:00.000Z')

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  summary: 'It is a thing. It matters.',
  source_title: 'A title',
  source_url: 'https://fixture.test/a',
  created_at: SINCE,
  source_slug: 'arxiv',
  ...over,
})

function recorder(selectRows: Record<string, unknown>[] = []) {
  const queries: Array<{ text: string; values: unknown[] }> = []
  const sql: Sql = async (strings, ...values) => {
    const text = strings.join('?')
    queries.push({ text, values })
    if (text.includes('FROM summaries')) return selectRows
    if (text.includes('UPDATE seen_items')) return [{ id: 1 }]
    return []
  }
  return { sql, queries }
}

describe('selectDigestItems', () => {
  it('selects summaries in the window that have not been posted', async () => {
    const { sql, queries } = recorder([row()])
    await selectDigestItems(sql, { since: SINCE, limit: 10 })
    const q = queries[0]
    expect(q.text).toMatch(/FROM summaries s/)
    expect(q.text).toMatch(/JOIN raw_items r ON r\.id = s\.raw_item_id/)
    expect(q.text).toMatch(/JOIN sources src ON src\.id = r\.source_id/)
    expect(q.text).toMatch(/LEFT JOIN seen_items si ON si\.url = r\.url/)
    expect(q.text).toMatch(/s\.created_at >= \?/)
    expect(q.text).toMatch(/si\.posted_at IS NULL/)
    expect(q.text).toMatch(/ORDER BY s\.created_at ASC, s\.id ASC/)
    expect(q.text).toMatch(/LIMIT \?/)
    expect(q.values).toContainEqual(SINCE)
    expect(q.values).toContain(10)
  })

  it('reads the summary provenance columns, never the raw item title/url', async () => {
    const { sql, queries } = recorder([])
    await selectDigestItems(sql, { since: SINCE, limit: 5 })
    const text = queries[0].text
    expect(text).toMatch(/s\.source_title/)
    expect(text).toMatch(/s\.source_url/)
    expect(text).not.toMatch(/r\.title/)
    expect(text).not.toMatch(/r\.url\b(?!\s)/)
  })

  it('maps rows to the expected shape', async () => {
    const { sql } = recorder([row({ id: '42', created_at: '2026-12-11T01:00:00.000Z' })])
    const [item] = await selectDigestItems(sql, { since: SINCE, limit: 5 })
    expect(item).toEqual({
      id: 42,
      summary: 'It is a thing. It matters.',
      sourceTitle: 'A title',
      sourceUrl: 'https://fixture.test/a',
      createdAt: new Date('2026-12-11T01:00:00.000Z'),
      sourceSlug: 'arxiv',
    })
  })

  it('returns nothing, and issues no query, for a non-positive limit', async () => {
    const { sql, queries } = recorder([row()])
    expect(await selectDigestItems(sql, { since: SINCE, limit: 0 })).toEqual([])
    expect(queries).toHaveLength(0)
  })

  it('returns an empty selection unchanged, so the run can post the fallback', async () => {
    const { sql } = recorder([])
    expect(await selectDigestItems(sql, { since: SINCE, limit: 5 })).toEqual([])
  })

  it('counts a row with no seen_items match as unposted', async () => {
    // `si.posted_at IS NULL` is true when the LEFT JOIN produced no row at all,
    // so an item the ingester never recorded in seen_items is still eligible.
    const { sql, queries } = recorder([row()])
    await selectDigestItems(sql, { since: SINCE, limit: 5 })
    expect(queries[0].text).toMatch(/\(si\.posted_at IS NULL\)/)
    // No INNER JOIN on seen_items, which would have excluded such a row.
    expect(queries[0].text).not.toMatch(/(?<!LEFT )JOIN seen_items/)
  })
})

describe('markPosted', () => {
  it('updates only posted_at, only for the given urls, only when unposted', async () => {
    const { sql, queries } = recorder()
    await markPosted(sql, ['https://fixture.test/a', 'https://fixture.test/b'], AT)
    const q = queries[0]
    expect(q.text).toMatch(/UPDATE seen_items/)
    expect(q.text).toMatch(/SET posted_at = \?/)
    expect(q.text).toMatch(/WHERE url = ANY\(\?\)/)
    expect(q.text).toMatch(/AND posted_at IS NULL/)
    expect(q.values).toContainEqual(['https://fixture.test/a', 'https://fixture.test/b'])
    expect(q.values).toContainEqual(AT)
  })

  it('does not touch first_seen_at or any other column', async () => {
    const { sql, queries } = recorder()
    await markPosted(sql, ['https://fixture.test/a'], AT)
    expect(queries[0].text).not.toMatch(/first_seen_at/)
    expect(queries[0].text).not.toMatch(/source_id/)
  })

  it('de-duplicates and drops blank urls so it never stamps an empty value', async () => {
    const { sql, queries } = recorder()
    await markPosted(sql, ['https://fixture.test/a', 'https://fixture.test/a', '  '], AT)
    expect(queries[0].values).toContainEqual(['https://fixture.test/a'])
  })

  it('issues no query for an empty url list', async () => {
    const { sql, queries } = recorder()
    expect(await markPosted(sql, [], AT)).toEqual({ marked: 0 })
    expect(queries).toHaveLength(0)
  })

  it('reports how many rows the update actually stamped', async () => {
    const sql: Sql = async (strings) => {
      const text = strings.join('?')
      // One of the two urls was already posted, so the WHERE matched one row.
      return text.includes('UPDATE seen_items')
        ? ([{ id: 7 }] as Record<string, unknown>[])
        : []
    }
    expect(await markPosted(sql, ['https://fixture.test/a'], AT)).toEqual({ marked: 1 })
  })
})
