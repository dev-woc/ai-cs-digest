import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { anthropic } from '@/lib/ingest/sources/anthropic'
import { AI_KEYWORDS, hn } from '@/lib/ingest/sources/hn'

const fx = (n: string) => readFileSync(join(__dirname, '../fixtures/ingest', n), 'utf8')
const ok = (body: string) => new Response(body, { status: 200 })

describe('hn source', () => {
  it('keyword regex is word-boundary and case-insensitive', () => {
    expect(AI_KEYWORDS.test('an ai thing')).toBe(true)
    expect(AI_KEYWORDS.test('Rail systems')).toBe(false)
    expect(AI_KEYWORDS.test('Maintain it')).toBe(false)
  })

  it('filters by keyword and falls back to the HN item URL', async () => {
    const f = vi.fn(async () => ok(fx('hn.json'))) as unknown as typeof fetch
    const items = await hn.fetchItems(f)
    expect(items.map((i) => i.externalId)).toEqual(['1', '2'])
    expect(items[0].url).toBe('https://fixture.test/llm')
    expect(items[1].url).toBe('https://news.ycombinator.com/item?id=2')
    expect(items[0].authors).toEqual(['alice'])
    expect(items[0].publishedAt?.getTime()).toBe(1765360000 * 1000)
  })

  it('throws on HTTP error with status', async () => {
    const f = (async () => new Response('x', { status: 503 })) as typeof fetch
    await expect(hn.fetchItems(f)).rejects.toThrow('503')
  })
})

describe('anthropic source', () => {
  const now = new Date('2026-12-11T00:00:00Z')
  const pages: Record<string, string> = {
    'https://www.anthropic.com/news/fresh-post': `<html><head>
      <title>Ignored \\ Anthropic</title>
      <meta property="og:title" content="Fresh &amp; New \\ Anthropic">
      <meta property="og:description" content="A description">
      <meta property="article:published_time" content="2026-12-10T09:00:00Z">
      </head></html>`,
    'https://www.anthropic.com/news/no-title-post': '<html><head></head><body>hi</body></html>',
    'https://www.anthropic.com/news/seen-post': '<html><head><title>Seen \\ Anthropic</title></head></html>',
  }

  function makeFetch() {
    const calls: string[] = []
    const f = (async (url: string) => {
      calls.push(url)
      if (url.endsWith('/sitemap.xml')) return ok(fx('sitemap.xml'))
      return pages[url] ? ok(pages[url]) : new Response('', { status: 404 })
    }) as unknown as typeof fetch
    return { f, calls }
  }

  it('filters the sitemap, extracts titles, skips no-title pages and seen URLs', async () => {
    const { f, calls } = makeFetch()
    const isSeen = async (u: string) => u === 'https://www.anthropic.com/news/seen-post'
    const items = await anthropic.fetchItems(f, { now, isSeen })
    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('Fresh & New')
    expect(items[0].excerpt).toBe('A description')
    expect(items[0].publishedAt?.toISOString()).toBe('2026-12-10T09:00:00.000Z')
    expect(calls.sort()).toEqual([
      'https://www.anthropic.com/news/fresh-post',
      'https://www.anthropic.com/news/no-title-post',
      'https://www.anthropic.com/sitemap.xml',
    ])
  })

  it('never uses lastmod as publishedAt and falls back to <title>', async () => {
    const f = (async (url: string) =>
      url.endsWith('sitemap.xml')
        ? ok(fx('sitemap.xml'))
        : ok('<title>Plain Title \\ Anthropic</title>')) as unknown as typeof fetch
    const items = await anthropic.fetchItems(f, { now })
    expect(items.every((i) => i.title === 'Plain Title')).toBe(true)
    expect(items.every((i) => i.publishedAt === null)).toBe(true)
  })
})
