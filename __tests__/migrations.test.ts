import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'db', 'migrations')
const files = readdirSync(dir).filter((f) => f.endsWith('.sql'))
const initial = readFileSync(join(dir, '0001_initial_schema.sql'), 'utf8')

describe('migrations', () => {
  it('files are well-named with unique numbers', () => {
    const nums = files.map((f) => {
      expect(f).toMatch(/^\d{4}_[a-z0-9_]+\.sql$/)
      return f.slice(0, 4)
    })
    expect(new Set(nums).size).toBe(nums.length)
  })

  it('0001 creates the core tables', () => {
    for (const t of ['sources', 'raw_items', 'summaries', 'seen_items']) {
      expect(initial).toMatch(new RegExp('create\\s+table\\s+' + t + '\\b', 'i'))
    }
  })

  it('has a unique URL index on seen_items', () => {
    expect(initial).toMatch(/create\s+unique\s+index\s+\w+\s+on\s+seen_items\s*\(url\)/i)
  })

  it('declares foreign keys', () => {
    expect(initial).toMatch(/references\s+sources/i)
    expect(initial).toMatch(/references\s+raw_items/i)
  })

  it('contains no seed data', () => {
    expect(initial).not.toMatch(/insert\s+into/i)
    expect(initial).not.toMatch(/\bcopy\b/i)
  })
})
