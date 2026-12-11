import { describe, it, expect } from 'vitest'
import { getDatabaseUrl } from '@/lib/db'

describe('getDatabaseUrl', () => {
  it('returns DATABASE_URL when set', () => {
    const url = 'postgresql://user:pw@host.invalid/db'
    expect(getDatabaseUrl({ DATABASE_URL: url })).toBe(url)
  })

  it('throws when DATABASE_URL is missing', () => {
    expect(() => getDatabaseUrl({})).toThrow(/DATABASE_URL/)
  })

  it('throws when DATABASE_URL is empty', () => {
    expect(() => getDatabaseUrl({ DATABASE_URL: '' })).toThrow(/DATABASE_URL/)
  })
})
