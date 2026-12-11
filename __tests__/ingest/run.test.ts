import { describe, expect, it, vi } from 'vitest'
import { runIngest } from '@/lib/ingest/run'
import type { Sql } from '@/lib/ingest/store'
import { fetchText, type SourceDef } from '@/lib/ingest/types'

const sql: Sql = async (strings) => {
  const text = strings.join('?')
  if (text.includes('INTO sources')) return [{ id: 1 }]
  if (text.includes('INTO seen_items')) return [{ id: 1 }]
  return []
}

const good = (slug: string): SourceDef => ({
  slug,
  name: slug,
  kind: 'rss',
  url: 'https://fixture.test/' + slug,
  async fetchItems() {
    return [
      { externalId: null, url: `https://fixture.test/${slug}/1`, title: 't', excerpt: null, authors: null, publishedAt: null, raw: {} },
    ]
  },
})

describe('runIngest', () => {
  it('isolates a rejecting source and an HTTP 500 source', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const rejecting: SourceDef = {
      ...good('boom'),
      async fetchItems() {
        throw new Error('network down')
      },
    }
    const http500: SourceDef = {
      ...good('five'),
      async fetchItems(f) {
        await fetchText(f, 'https://fixture.test/five')
        return []
      },
    }
    const fetchFn = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    const res = await runIngest({ sql, fetchFn, sources: [good('a'), rejecting, http500, good('b')] })
    const by = Object.fromEntries(res.map((r) => [r.slug, r]))
    expect(by.a).toMatchObject({ ok: true, inserted: 1 })
    expect(by.b).toMatchObject({ ok: true, inserted: 1 })
    expect(by.boom.ok).toBe(false)
    expect(by.boom.error).toContain('network down')
    expect(by.five.ok).toBe(false)
    expect(by.five.error).toContain('500')
    expect(spy).toHaveBeenCalledTimes(2)
    spy.mockRestore()
  })
})
