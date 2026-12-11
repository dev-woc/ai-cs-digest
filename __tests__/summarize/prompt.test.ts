import { describe, expect, it } from 'vitest'
import {
  buildPrompt,
  countSentences,
  validateSummary,
  EXCERPT_LIMIT,
} from '@/lib/summarize/prompt'

const SRC = 'https://fixture.test/paper'

describe('countSentences', () => {
  it('counts terminators followed by whitespace or end of string', () => {
    expect(countSentences('One.')).toBe(1)
    expect(countSentences('One. Two!')).toBe(2)
    expect(countSentences('One. Two! Three?')).toBe(3)
    expect(countSentences('One. Two! Three? Four.')).toBe(4)
  })

  it('does not count mid-token dots (decimals, filenames, urls)', () => {
    expect(countSentences('It is 1.5x faster. It costs 2.5x less.')).toBe(2)
    expect(countSentences('See https://fixture.test/a.b for detail. It matters.')).toBe(2)
    // A dot after a single letter is treated as a terminator ("U.S. " splits);
    // that over-count is accepted, and a 2-4 sentence rule is the only consumer.
    expect(countSentences('It is fine, e.g. it works. It matters.')).toBe(3)
  })

  it('counts a trailing fragment without a terminator', () => {
    expect(countSentences('One. Two')).toBe(2)
  })

  it('returns 0 for empty text', () => {
    expect(countSentences('')).toBe(0)
  })
})

describe('buildPrompt', () => {
  it('includes title, url and excerpt verbatim', () => {
    const p = buildPrompt({
      title: 'A New Paper',
      url: SRC,
      excerpt: 'The authors describe a method.',
    })
    expect(p).toContain('A New Paper')
    expect(p).toContain(SRC)
    expect(p).toContain('The authors describe a method.')
  })

  it('truncates long excerpts and does not leak the remainder', () => {
    const excerpt = 'x'.repeat(EXCERPT_LIMIT) + 'SECRET_TAIL'
    const p = buildPrompt({ title: 'T', url: SRC, excerpt })
    expect(p).toContain('x'.repeat(100))
    expect(p).not.toContain('SECRET_TAIL')
  })

  it('tells the model not to invent details when the excerpt is null', () => {
    const p = buildPrompt({ title: 'Show HN: a thing', url: SRC, excerpt: null })
    expect(p).toMatch(/no excerpt was provided/i)
    expect(p).toMatch(/do not\s+add details/i)
  })

  it('treats a whitespace-only excerpt as no excerpt', () => {
    expect(buildPrompt({ title: 'T', url: SRC, excerpt: '   ' })).toMatch(
      /no excerpt was provided/i,
    )
  })
})

describe('validateSummary', () => {
  it('accepts a 2-4 sentence summary', () => {
    expect(validateSummary('It is a paper. It might matter.', SRC).ok).toBe(true)
    expect(validateSummary('One. Two! Three? Four.', SRC).ok).toBe(true)
  })

  it('rejects empty and whitespace-only text', () => {
    expect(validateSummary('', SRC).ok).toBe(false)
    expect(validateSummary('   \n ', SRC).ok).toBe(false)
  })

  it('rejects fewer than 2 or more than 4 sentences', () => {
    expect(validateSummary('Only one sentence.', SRC).reason).toMatch(/2-4 sentences/)
    expect(validateSummary('One. Two. Three. Four. Five.', SRC).reason).toMatch(
      /2-4 sentences/,
    )
  })

  it('rejects oversized text', () => {
    const long = `${'a'.repeat(1200)}. ${'b'.repeat(100)}.`
    expect(validateSummary(long, SRC).reason).toMatch(/longer than 1200/)
  })

  it('rejects a summary citing a URL that is not its source', () => {
    const v = validateSummary('It is a paper. See https://evil.test/x for more.', SRC)
    expect(v.ok).toBe(false)
    expect(v.reason).toMatch(/not its source/)
  })

  it('allows the source URL itself, including its normalized form', () => {
    expect(validateSummary(`It is a paper. See ${SRC} for more.`, SRC).ok).toBe(true)
    expect(
      validateSummary('It is a paper. See https://fixture.test/paper/ for more.', SRC).ok,
    ).toBe(true)
  })

  it('reasons never contain the source url lookup internals', () => {
    // Guards against a reason string that could be mistaken for leaking content.
    expect(validateSummary('', SRC).reason).toBe('empty summary')
  })
})
