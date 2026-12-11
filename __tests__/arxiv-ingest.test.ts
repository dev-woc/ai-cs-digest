import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ARXIV_MIN_INTERVAL_MS,
  MAX_RESULTS_PER_RUN,
  PAGE_SIZE,
  buildQueryUrl,
} from '@/lib/ingest/arxiv/fetch'
import { runArxivIngest } from '@/lib/ingest/arxiv/index'
import type { Sql } from '@/lib/ingest/arxiv/store'

const fx = (n: string) => readFileSync(join(__dirname, 'fixtures', n), 'utf8')
const ok = (body: string) => new Response(body, { status: 200 })

interface Call {
  text: string
  values: unknown[]
}

function fakeSql(opts: { seen?: string[]; failOn?: string } = {}) {
  const calls: Call[] = []
  const seenDb = new Set(opts.seen ?? [])
  const sql: Sql = async (strings, ...values) => {
    const text = strings.join('?')
    calls.push({ text, values })
    if (text.includes('INSERT INTO sources')) return []
    if (text.includes('SELECT id FROM sources')) return [{ id: 1 }]
    if (text.includes('SELECT external_id FROM seen_items')) {
      return (values[1] as string[])
        .filter((i) => seenDb.has(i))
        .map((external_id) => ({ external_id }))
    }
    if (text.includes('INSERT INTO seen_items')) {
      const id = values[1] as string
      if (id === opts.failOn) throw new Error('db boom')
      if (seenDb.has(id)) return []
      seenDb.add(id)
      return [{ id: 1 }]
    }
    return []
  }
  const inserts = () => calls.filter((c) => c.text.includes('INSERT INTO raw_items'))
  return { sql, calls, inserts }
}

const logger = () => ({ error: vi.fn(), log: vi.fn() })
const now = () => new Date('2024-01-10T12:00:00Z')

describe('runArxivIngest', () => {
  it('inserts fixture entries with versionless ids and exact values', async () => {
    const db = fakeSql()
    const fetchImpl = vi.fn(async () => ok(fx('arxiv-feed.xml')))
    const r = await runArxivIngest({
      sql: db.sql, fetchImpl, sleep: async () => {}, now, logger: logger(),
    })
    expect(r.ok).toBe(true)
    expect(r.inserted).toBe(3)
    const first = db.inserts()[0].values
    expect(first).toContain('hep-ex/0307015')
    expect(first).toContain('https://arxiv.org/abs/hep-ex/0307015')
    expect(first).toContain('Fixture Old Style Title')
    expect(first).toContain('Fixture abstract one spans lines.')
    expect(first).toContainEqual(['Alice Fixture', 'Bob Sample'])
    expect(first).toContain('2003-07-07T13:46:39.000Z')
    const url = String((fetchImpl.mock.calls[0] as unknown[])[0])
    expect(url).toContain('export.arxiv.org/api/query')
    expect(decodeURIComponent(url.replace(/\+/g, ' '))).toContain('cat:cs.CL')
  })

  it('dedupes v1/v2 and repeats within a run', async () => {
    const dup = fx('arxiv-feed.xml').replace('2401.00002v1', '2401.00001v1')
    const db = fakeSql()
    const r = await runArxivIngest({
      sql: db.sql, fetchImpl: async () => ok(dup), sleep: async () => {}, now, logger: logger(),
    })
    expect(r.inserted).toBe(2)
    expect(r.duplicates).toBe(1)
    expect(db.inserts()).toHaveLength(2)
  })

  it('counts already-seen ids as duplicates with no raw_items insert', async () => {
    const db = fakeSql({ seen: ['hep-ex/0307015', '2401.00001', '2401.00002'] })
    const r = await runArxivIngest({
      sql: db.sql, fetchImpl: async () => ok(fx('arxiv-feed.xml')), sleep: async () => {}, now, logger: logger(),
    })
    expect(r.inserted).toBe(0)
    expect(r.duplicates).toBe(3)
    expect(db.inserts()).toHaveLength(0)
  })

  it('paginates sequentially with >=3s sleeps and respects the cap', async () => {
    const events: string[] = []
    const sleepArgs: number[] = []
    const total = 10_000
    const fetchImpl = vi.fn(async (u: string) => {
      events.push('fetch')
      const start = Number(new URL(u).searchParams.get('start'))
      const n = Number(new URL(u).searchParams.get('max_results'))
      expect(n).toBeLessThanOrEqual(2000)
      expect(new URL(u).searchParams.get('sortBy')).toBe('submittedDate')
      const entries = Array.from({ length: n }, (_, i) => {
        const id = `2401.${String(start + i).padStart(5, '0')}`
        return `<entry><id>http://arxiv.org/abs/${id}v1</id><title>T${id}</title><summary>s</summary></entry>`
      }).join('')
      return ok(
        `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/"><opensearch:totalResults>${total}</opensearch:totalResults>${entries}</feed>`,
      )
    })
    const sleep = async (ms: number) => {
      events.push('sleep')
      sleepArgs.push(ms)
    }
    const db = fakeSql()
    const r = await runArxivIngest({ sql: db.sql, fetchImpl, sleep, now, logger: logger() })
    const max = Math.ceil(MAX_RESULTS_PER_RUN / PAGE_SIZE)
    expect(fetchImpl.mock.calls.length).toBe(max)
    expect(r.fetched).toBe(MAX_RESULTS_PER_RUN)
    expect(events.join(',')).toBe(Array(max).fill('fetch').join(',sleep,'))
    expect(sleepArgs.every((ms) => ms >= 3000)).toBe(true)
    expect(ARXIV_MIN_INTERVAL_MS).toBeGreaterThanOrEqual(3000)
  })

  it('reports ok:false on HTTP 500 and logs', async () => {
    const lg = logger()
    const r = await runArxivIngest({
      sql: fakeSql().sql,
      fetchImpl: async () => new Response('x', { status: 500 }),
      sleep: async () => {}, now, logger: lg,
    })
    expect(r.ok).toBe(false)
    expect(r.errors.length).toBeGreaterThan(0)
    expect(lg.error).toHaveBeenCalled()
  })

  it('reports ok:false on network throw', async () => {
    const lg = logger()
    const r = await runArxivIngest({
      sql: fakeSql().sql,
      fetchImpl: async () => { throw new Error('net down') },
      sleep: async () => {}, now, logger: lg,
    })
    expect(r.ok).toBe(false)
    expect(r.errors[0]).toContain('net down')
    expect(lg.error).toHaveBeenCalled()
  })

  it('reports ok:false on an error feed', async () => {
    const lg = logger()
    const r = await runArxivIngest({
      sql: fakeSql().sql,
      fetchImpl: async () => ok(fx('arxiv-error.xml')),
      sleep: async () => {}, now, logger: lg,
    })
    expect(r.ok).toBe(false)
    expect(r.errors[0]).toContain('incorrect id format')
    expect(lg.error).toHaveBeenCalled()
  })

  it('continues after a DB failure on one entry', async () => {
    const lg = logger()
    const db = fakeSql({ failOn: '2401.00001' })
    const r = await runArxivIngest({
      sql: db.sql, fetchImpl: async () => ok(fx('arxiv-feed.xml')), sleep: async () => {}, now, logger: lg,
    })
    expect(r.inserted).toBe(2)
    expect(r.errors).toHaveLength(1)
    expect(lg.error).toHaveBeenCalled()
  })
})

describe('buildQueryUrl', () => {
  it('includes categories, sort and bounded page size', () => {
    const u = buildQueryUrl({
      start: 0, maxResults: PAGE_SIZE,
      from: new Date('2024-01-01T00:00:00Z'), to: new Date('2024-01-08T00:00:00Z'),
    })
    const q = new URL(u).searchParams
    const sq = q.get('search_query')!
    for (const c of ['cat:cs.AI', 'cat:cs.LG', 'cat:cs.CL']) expect(sq).toContain(c)
    expect(sq).toContain('submittedDate:[202401010000 TO 202401080000]')
    expect(q.get('sortBy')).toBe('submittedDate')
    expect(Number(q.get('max_results'))).toBeLessThanOrEqual(2000)
  })
})
