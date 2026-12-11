import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseFeed } from '@/lib/ingest/rss'

const fx = (n: string) => readFileSync(join(__dirname, '../fixtures/ingest', n), 'utf8')

describe('parseFeed', () => {
  it('parses RSS 2.0 with CDATA, strips HTML, skips items missing title/link', () => {
    const items = parseFeed(fx('rss2.xml'))
    expect(items).toHaveLength(2)
    expect(items[0].title).toBe('Fixture One & Friends')
    expect(items[0].externalId).toBe('guid-1')
    expect(items[0].excerpt).toBe('Hello world & more')
    expect(items[0].authors).toEqual(['Fixture Author'])
    expect(items[0].publishedAt?.toISOString()).toBe('2025-12-10T10:00:00.000Z')
    expect(items[1].excerpt).toBeNull()
    expect(items[1].publishedAt).toBeNull()
  })

  it('handles a single item', () => {
    const items = parseFeed(fx('rss2-single.xml'))
    expect(items.map((i) => i.title)).toEqual(['Only Item'])
  })

  it('parses Atom preferring rel=alternate', () => {
    const items = parseFeed(fx('atom.xml'))
    expect(items).toHaveLength(1)
    expect(items[0].url).toBe('https://fixture.test/atom-1')
    expect(items[0].externalId).toBe('urn:fixture:1')
    expect(items[0].publishedAt?.toISOString()).toBe('2025-12-09T08:00:00.000Z')
    expect(items[0].excerpt).toBe('Atom summary')
  })

  it('truncates excerpts to 500 chars', () => {
    const xml = `<rss><channel><item><title>T</title><link>https://fixture.test/t</link><description>${'x'.repeat(900)}</description></item></channel></rss>`
    expect(parseFeed(xml)[0].excerpt).toHaveLength(500)
  })

  it('throws on malformed XML or missing root', () => {
    expect(() => parseFeed('<rss><channel><item></rss>')).toThrow()
    expect(() => parseFeed('<html><body/></html>')).toThrow()
    expect(() => parseFeed('')).toThrow()
  })
})
