import { describe, expect, it } from 'vitest'
import { insertSummary, selectUnsummarized, type Sql } from '@/lib/summarize/store'

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  title: 'T',
  url: 'https://fixture.test/a',
  excerpt: null,
  source_slug: 'arxiv',
  ...over,
})

const insert: Parameters<typeof insertSummary>[1] = {
  rawItemId: 7,
  summary: 'It is a thing. It matters.',
  model: 'm1',
  sourceTitle: 'Ground Truth Title',
  sourceUrl: 'https://fixture.test/a',
}

function recorder(selectRows: Record<string, unknown>[] = []) {
  const queries: Array<{ text: string; values: unknown[] }> = []
  const sql: Sql = async (strings, ...values) => {
    const text = strings.join('?')
    queries.push({ text, values })
    if (text.includes('FROM raw_items')) return selectRows
    if (text.includes('INTO summaries')) return [{ id: 1 }]
    return []
  }
  return { sql, queries }
}

describe('selectUnsummarized', () => {
  it('joins sources and filters out items already summarized by a pool model', async () => {
    const { sql, queries } = recorder([row()])
    await selectUnsummarized(sql, ['m1', 'm2'], 10)
    const q = queries[0]
    expect(q.text).toMatch(/FROM raw_items r/)
    expect(q.text).toMatch(/JOIN sources s/)
    expect(q.text).toMatch(/LEFT JOIN summaries m ON m\.raw_item_id = r\.id/)
    expect(q.text).toMatch(/m\.model = ANY/)
    expect(q.text).toMatch(/WHERE m\.id IS NULL/)
    expect(q.text).toMatch(/ORDER BY r\.fetched_at DESC/)
    expect(q.text).toMatch(/LIMIT/)
    expect(q.values).toContainEqual(['m1', 'm2'])
    expect(q.values).toContain(10)
  })

  it('applies no kind or slug filter, so both ingesters are covered', async () => {
    const { sql, queries } = recorder([])
    await selectUnsummarized(sql, ['m1'], 5)
    expect(queries[0].text).not.toMatch(/\bkind\b/)
    expect(queries[0].text).not.toMatch(/slug\s*=/)
    // `source_slug` is selected for reporting, but never filtered on.
    expect(queries[0].text).toMatch(/s\.slug AS source_slug/)
  })

  it('maps rows to the expected shape and normalizes a missing excerpt to null', async () => {
    const { sql } = recorder([row({ id: '42', excerpt: undefined })])
    const [item] = await selectUnsummarized(sql, ['m1'], 5)
    expect(item).toEqual({
      id: 42,
      title: 'T',
      url: 'https://fixture.test/a',
      excerpt: null,
      source_slug: 'arxiv',
    })
  })

  it('returns only rows the join did not match, so a pre-summarized id is absent', async () => {
    // The fake DB applies the same filter the SQL asks for: id 1 already has a
    // summary from `m1`, so it comes back only when the pool excludes `m1`.
    const rows = [
      row({ id: 1, source_slug: 'arxiv' }),
      row({ id: 2, source_slug: 'hn' }),
    ]
    const filteringSql = (pool: string[]): Sql => async (strings) => {
      const text = strings.join('?')
      if (!text.includes('FROM raw_items')) return []
      return pool.includes('m1')
        ? (rows.slice(1) as unknown as Record<string, unknown>[])
        : (rows as unknown as Record<string, unknown>[])
    }
    expect((await selectUnsummarized(filteringSql(['m1']), ['m1'], 10)).map((r) => r.id)).toEqual([
      2,
    ])
    // With a different pool, the same row is a candidate again.
    expect(
      (await selectUnsummarized(filteringSql(['m2']), ['m2'], 10)).map((r) => r.id),
    ).toEqual([1, 2])
  })

  it('returns nothing, and issues no query, for an empty pool or non-positive limit', async () => {
    const { sql, queries } = recorder([row()])
    expect(await selectUnsummarized(sql, [], 10)).toEqual([])
    expect(await selectUnsummarized(sql, ['m1'], 0)).toEqual([])
    expect(queries).toHaveLength(0)
  })
})

describe('insertSummary', () => {
  it('writes stored provenance verbatim, taking it from the raw row', async () => {
    const { sql, queries } = recorder()
    await insertSummary(sql, insert)
    const q = queries.find((x) => x.text.includes('INTO summaries'))!
    expect(q.values).toContain(7)
    expect(q.values).toContain('Ground Truth Title')
    expect(q.values).toContain('https://fixture.test/a')
    expect(q.values).toContain('m1')
  })

  it('is idempotent via ON CONFLICT (raw_item_id, model) DO NOTHING', async () => {
    const { sql, queries } = recorder()
    await insertSummary(sql, insert)
    const text = queries.find((x) => x.text.includes('INTO summaries'))!.text
    expect(text).toMatch(/ON CONFLICT \(raw_item_id, model\) DO NOTHING/)
    expect(text).toMatch(/RETURNING id/)
  })

  it('reports inserted: false when the conflict returns no row', async () => {
    const sql: Sql = async () => []
    expect(await insertSummary(sql, insert)).toEqual({ inserted: false })
  })
})
