import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The provenance columns are what make "this summary describes *that* item"
 * checkable in the database, so the schema must guarantee they are present and
 * non-null. Kept in its own file so the pre-existing `migrations.test.ts` is
 * untouched.
 */

const root = process.cwd()
const dir = join(root, 'db', 'migrations')
const provenance = readFileSync(join(dir, '0002_summary_provenance.sql'), 'utf8')

describe('0002_summary_provenance', () => {
  it('is named per the migration convention', () => {
    expect('0002_summary_provenance.sql').toMatch(/^\d{4}_[a-z0-9_]+\.sql$/)
  })

  it('adds both provenance columns as NOT NULL', () => {
    expect(provenance).toMatch(
      /add\s+column\s+source_title\s+text\s+not\s+null/i,
    )
    expect(provenance).toMatch(/add\s+column\s+source_url\s+text\s+not\s+null/i)
  })

  it('documents that the columns are copied ground truth, not model output', () => {
    expect(provenance).toMatch(/comment\s+on\s+column\s+summaries\.source_title/i)
    expect(provenance).toMatch(/comment\s+on\s+column\s+summaries\.source_url/i)
    expect(provenance).toMatch(/never model output/i)
  })

  it('alters rather than recreates, keeping existing rows addressable', () => {
    expect(provenance).toMatch(/alter\s+table\s+summaries/i)
    expect(provenance).not.toMatch(/drop\s+table/i)
    expect(provenance).not.toMatch(/create\s+table/i)
  })

  it('contains no seed data', () => {
    expect(provenance).not.toMatch(/insert\s+into/i)
  })

  it('leaves 0001 byte-identical to the committed version', () => {
    const committed = execFileSync(
      'git',
      ['show', 'HEAD:db/migrations/0001_initial_schema.sql'],
      { cwd: root, encoding: 'utf8' },
    )
    expect(readFileSync(join(dir, '0001_initial_schema.sql'), 'utf8')).toBe(committed)
  })
})
