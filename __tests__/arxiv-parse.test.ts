import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ArxivApiError, parseArxivFeed } from '@/lib/ingest/arxiv/parse'

const fx = (n: string) =>
  readFileSync(join(__dirname, 'fixtures', n), 'utf8')

describe('parseArxivFeed', () => {
  it('parses entries from the fixture feed', () => {
    const f = parseArxivFeed(fx('arxiv-feed.xml'))
    expect(f.totalResults).toBe(3)
    expect(f.entries).toHaveLength(3)
    const [old, versioned, cross] = f.entries
    expect(old.arxivId).toBe('hep-ex/0307015')
    expect(old.version).toBe(1)
    expect(old.title).toBe('Fixture Old Style Title')
    expect(old.summary).toBe('Fixture abstract one spans lines.')
    expect(old.authors).toEqual(['Alice Fixture', 'Bob Sample'])
    expect(old.published).toBe('2003-07-07T13:46:39.000Z')
    expect(old.pdfUrl).toBe('http://arxiv.org/pdf/hep-ex/0307015v1')
    expect(versioned.arxivId).toBe('2401.00001')
    expect(versioned.version).toBe(2)
    expect(versioned.comment).toBe('10 pages')
    expect(versioned.primaryCategory).toBe('cs.LG')
    expect(cross.primaryCategory).toBe('cs.CL')
    expect(cross.categories).toEqual(['cs.CL', 'cs.AI'])
  })

  it('returns no entries for an empty feed', () => {
    const f = parseArxivFeed(fx('arxiv-empty.xml'))
    expect(f.totalResults).toBe(0)
    expect(f.entries).toEqual([])
  })

  it('throws ArxivApiError for an error feed', () => {
    expect(() => parseArxivFeed(fx('arxiv-error.xml'))).toThrow(ArxivApiError)
    expect(() => parseArxivFeed(fx('arxiv-error.xml'))).toThrow(
      'incorrect id format for 1234',
    )
  })

  it('skips entries missing id or title without inventing values', () => {
    const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
      <entry><id>http://arxiv.org/abs/2401.1v1</id><summary>x</summary></entry>
      <entry><title>No id</title></entry>
      <entry><id>http://arxiv.org/abs/2401.2v1</id><title>Ok</title><summary>s</summary></entry>
    </feed>`
    const f = parseArxivFeed(xml)
    expect(f.entries.map((e) => e.arxivId)).toEqual(['2401.2'])
    expect(f.skippedInvalid).toBe(2)
  })
})
