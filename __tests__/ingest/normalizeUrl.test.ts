import { describe, expect, it } from 'vitest'
import { normalizeUrl } from '@/lib/ingest/normalizeUrl'

describe('normalizeUrl', () => {
  it('lowercases host, upgrades http, strips fragment and tracking params', () => {
    expect(
      normalizeUrl('http://Fixture.TEST/Path/?utm_source=a&fbclid=b&gclid=c&ref=d&z=1&a=2#frag'),
    ).toBe('https://fixture.test/Path?a=2&z=1')
  })

  it('keeps host as-is (no www stripping) and root slash', () => {
    expect(normalizeUrl('https://www.fixture.test/')).toBe('https://www.fixture.test/')
  })

  it('returns null for unparsable or non-http(s)', () => {
    expect(normalizeUrl('not a url')).toBeNull()
    expect(normalizeUrl('ftp://fixture.test/x')).toBeNull()
    expect(normalizeUrl('javascript:alert(1)')).toBeNull()
  })
})
