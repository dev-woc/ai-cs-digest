import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_CHARS,
  DISCORD_CONTENT_LIMIT,
  GROUPS,
  MAX_TITLE_CHARS,
  NO_ITEMS_MESSAGE,
  dedupeByUrl,
  digestHeader,
  formatDigest,
  type DigestItem,
} from '@/lib/digest/format'

const T = Date.UTC(2026, 11, 11, 9, 0, 0)

function item(over: Partial<DigestItem> = {}): DigestItem {
  return {
    id: 1,
    summary: 'It is a thing. It matters.',
    sourceTitle: 'A title',
    sourceUrl: 'https://fixture.test/a',
    createdAt: new Date(T),
    sourceSlug: 'arxiv',
    ...over,
  }
}

/** All messages with their header and `part i/N` label lines removed. */
function plain(messages: string[]): string {
  return messages
    .join('\n')
    .replace(/^\*\*AI\/CS digest[^\n]*\*\*\n/gm, '')
    .replace(/^… \(part \d+\/\d+\)\n/gm, '')
}

/**
 * Every whitespace-separated token emitted across all messages. A long line
 * split across messages shares no characters with itself, but every *word* of
 * it survives intact, so this is the right thing to assert loss against.
 */
function tokens(messages: string[]): Set<string> {
  return new Set(
    plain(messages)
      .split(/\s+/)
      .filter((t) => t !== ''),
  )
}

function expectNoLoss(messages: string[], text: string): void {
  const seen = tokens(messages)
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    expect(seen.has(word), `lost word: ${word}`).toBe(true)
  }
}

const groupOrder = (text: string): number[] =>
  ['**arXiv**', '**Hacker News**', '**Blogs**', '**TechCrunch**'].map((h) => {
    const i = text.indexOf(h)
    expect(i, `${h} missing`).toBeGreaterThanOrEqual(0)
    return i
  })

describe('formatDigest grouping', () => {
  it('emits groups in the fixed order arXiv, Hacker News, Blogs, TechCrunch', () => {
    const { messages } = formatDigest([
      item({ id: 1, sourceSlug: 'techcrunch', sourceUrl: 'https://fixture.test/tc' }),
      item({ id: 2, sourceSlug: 'anthropic', sourceUrl: 'https://fixture.test/an' }),
      item({ id: 3, sourceSlug: 'hn', sourceUrl: 'https://fixture.test/hn' }),
      item({ id: 4, sourceSlug: 'arxiv', sourceUrl: 'https://fixture.test/ax' }),
    ])
    const text = messages.join('\n')
    const [a, h, b, t] = groupOrder(text)
    expect(a).toBeLessThan(h)
    expect(h).toBeLessThan(b)
    expect(b).toBeLessThan(t)
  })

  it('puts the three lab blogs under one Blogs heading', () => {
    const { messages } = formatDigest([
      item({
        id: 1,
        sourceSlug: 'deepmind',
        sourceUrl: 'https://fixture.test/deepmind',
      }),
      item({ id: 2, sourceSlug: 'openai', sourceUrl: 'https://fixture.test/openai' }),
      item({
        id: 3,
        sourceSlug: 'anthropic',
        sourceUrl: 'https://fixture.test/anthropic',
      }),
    ])
    const text = messages.join('\n')
    expect(text.match(/\*\*Blogs\*\*/g)).toHaveLength(1)
    for (const slug of ['deepmind', 'openai', 'anthropic']) {
      expect(text).toContain(`https://fixture.test/${slug}`)
    }
  })

  it('emits a heading only for groups that actually appear', () => {
    const { messages } = formatDigest([item({ sourceSlug: 'hn' })])
    const text = messages.join('\n')
    expect(text).toContain('**Hacker News**')
    expect(text).not.toContain('**arXiv**')
    expect(text).not.toContain('**Blogs**')
    expect(text).not.toContain('**TechCrunch**')
    expect(GROUPS.map((g) => g.label)).toEqual([
      'arXiv',
      'Hacker News',
      'Blogs',
      'TechCrunch',
    ])
  })

  it('keeps an unknown slug in its own group, labelled with the slug, last', () => {
    const { messages } = formatDigest([
      item({ id: 1, sourceSlug: 'znews', sourceUrl: 'https://fixture.test/z', sourceTitle: 'Zed' }),
      item({ id: 2, sourceSlug: 'arxiv', sourceUrl: 'https://fixture.test/a2' }),
    ])
    const text = messages.join('\n')
    expect(text).toContain('**znews**')
    expect(text).toContain('Zed')
    expect(text.indexOf('**arXiv**')).toBeLessThan(text.indexOf('**znews**'))
    // Not relabelled into a group it isn't in.
    expect(text).not.toContain('**Blogs**')
  })

  it('orders several unknown slugs alphabetically after the known four', () => {
    const { messages } = formatDigest([
      item({ id: 1, sourceSlug: 'zeta', sourceUrl: 'https://fixture.test/1' }),
      item({ id: 2, sourceSlug: 'alpha', sourceUrl: 'https://fixture.test/2' }),
      item({ id: 3, sourceSlug: 'techcrunch', sourceUrl: 'https://fixture.test/3' }),
    ])
    const text = messages.join('\n')
    expect(text.indexOf('**TechCrunch**')).toBeLessThan(text.indexOf('**alpha**'))
    expect(text.indexOf('**alpha**')).toBeLessThan(text.indexOf('**zeta**'))
  })

  it('drops no item: every source url is covered and attributed to a message', () => {
    const items = [
      item({ id: 1, sourceSlug: 'arxiv', sourceUrl: 'https://fixture.test/1' }),
      item({ id: 2, sourceSlug: 'hn', sourceUrl: 'https://fixture.test/2' }),
      item({ id: 3, sourceSlug: 'openai', sourceUrl: 'https://fixture.test/3' }),
      item({ id: 4, sourceSlug: 'techcrunch', sourceUrl: 'https://fixture.test/4' }),
      item({ id: 5, sourceSlug: 'mystery', sourceUrl: 'https://fixture.test/5' }),
    ]
    const { urls, messageUrls, itemCount } = formatDigest(items)
    expect(itemCount).toBe(5)
    expect(urls).toEqual(items.map((i) => i.sourceUrl))
    expect(messageUrls.flat().sort()).toEqual([...urls].sort())
  })

  it('carries the group heading on the first item block of each group', () => {
    const { messages } = formatDigest([
      item({ id: 1, sourceSlug: 'hn', sourceUrl: 'https://fixture.test/1' }),
      item({ id: 2, sourceSlug: 'hn', sourceUrl: 'https://fixture.test/2' }),
    ])
    expect(messages.join('\n').match(/\*\*Hacker News\*\*/g)).toHaveLength(1)
  })
})

describe('formatDigest de-duplication', () => {
  it('collapses one source_url summarized by several pool models to one entry', () => {
    const { itemCount, messages } = formatDigest([
      item({
        id: 2,
        createdAt: new Date(T + 60_000),
        summary: 'The later model summary. It is the second one.',
        sourceUrl: 'https://fixture.test/same',
      }),
      item({
        id: 1,
        createdAt: new Date(T),
        summary: 'The earlier model summary. It is the first one.',
        sourceUrl: 'https://fixture.test/same',
      }),
    ])
    expect(itemCount).toBe(1)
    const text = messages.join('\n')
    expect(text).toContain('The earlier model summary.')
    expect(text).not.toContain('The later model summary.')
  })

  it('breaks a created_at tie with the lowest id', () => {
    const { messages } = formatDigest([
      item({ id: 9, summary: 'Id nine. Second sentence.', sourceUrl: 'https://fixture.test/t' }),
      item({ id: 3, summary: 'Id three. Second sentence.', sourceUrl: 'https://fixture.test/t' }),
    ])
    expect(messages.join('\n')).toContain('Id three.')
  })

  it('is exposed as dedupeByUrl and keeps first-appearance order', () => {
    const entries = dedupeByUrl([
      item({ id: 1, sourceUrl: 'https://fixture.test/b' }),
      item({ id: 2, sourceUrl: 'https://fixture.test/a' }),
      item({ id: 3, sourceUrl: 'https://fixture.test/b' }),
    ])
    expect(entries.map((e) => e.item.sourceUrl)).toEqual([
      'https://fixture.test/b',
      'https://fixture.test/a',
    ])
  })

  it('drops rows with no usable url rather than emitting a link-less entry', () => {
    const { itemCount, messages } = formatDigest([
      item({ id: 1, sourceUrl: '   ' }),
      item({ id: 2, sourceUrl: 'https://fixture.test/keep' }),
    ])
    expect(itemCount).toBe(1)
    expect(messages.join('\n')).not.toContain('A title\n\n')
  })
})

describe('formatDigest length limits', () => {
  it('never emits an item for an empty selection', () => {
    const f = formatDigest([])
    expect(f.messages).toEqual([])
    expect(f.itemCount).toBe(0)
    expect(f.messageUrls).toEqual([])
    expect(f.urls).toEqual([])
    expect(f.truncatedCount).toBe(0)
  })

  it('keeps every message within the default budget and the Discord cap', () => {
    const { messages } = formatDigest(
      Array.from({ length: 40 }, (_, i) =>
        item({
          id: i + 1,
          sourceUrl: `https://fixture.test/item-${i}`,
          sourceTitle: `Title number ${i}`,
          summary: 'A summary sentence. It might matter, at some length.',
        }),
      ),
    )
    expect(messages.length).toBeGreaterThan(1)
    for (const m of messages) {
      expect(m.length).toBeLessThanOrEqual(DEFAULT_MAX_CHARS)
      expect(m.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT)
    }
  })

  it('counts astral characters conservatively and still fits the cap', () => {
    const emoji = '🚀🛰️🧠'
    const { messages } = formatDigest(
      Array.from({ length: 60 }, (_, i) =>
        item({
          id: i + 1,
          sourceUrl: `https://fixture.test/e${i}`,
          sourceTitle: `Emoji title ${emoji} ${i}`,
          summary: `Emoji summary ${emoji} with words. Second sentence ${emoji}.`,
        }),
      ),
    )
    expect(messages.length).toBeGreaterThan(1)
    for (const m of messages) {
      // String.length counts UTF-16 code units, which is >= the code-point
      // count, so this bound is the conservative one Discord can only see as
      // smaller.
      expect(m.length).toBeLessThanOrEqual(DEFAULT_MAX_CHARS)
    }
  })

  it('respects a custom budget, and clamps a budget above the Discord cap', () => {
    const args = Array.from({ length: 12 }, (_, i) =>
      item({
        id: i + 1,
        sourceUrl: `https://fixture.test/x${i}`,
        summary: 'First sentence here. Second sentence here too.',
      }),
    )
    for (const m of formatDigest(args, { maxChars: 300 }).messages) {
      expect(m.length).toBeLessThanOrEqual(300)
    }
    for (const m of formatDigest(args, { maxChars: 9000 }).messages) {
      expect(m.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT)
    }
  })

  it('reserves room for the header and the part label in every message', () => {
    const header = '**AI/CS digest — 2026-12-11**'
    const { messages } = formatDigest(
      Array.from({ length: 30 }, (_, i) =>
        item({
          id: i + 1,
          sourceUrl: `https://fixture.test/h${i}`,
          summary: 'One sentence. And another sentence.',
        }),
      ),
      { maxChars: 400, header },
    )
    expect(messages.length).toBeGreaterThan(1)
    for (const m of messages) {
      expect(m.length).toBeLessThanOrEqual(400)
      expect(m.startsWith(header)).toBe(true)
      expect(m).toMatch(/^… \(part \d+\/\d+\)\n/m)
    }
  })

  it('fails closed on an absurdly small budget instead of emitting an over-long message', () => {
    // Below the header/part-label reserve no message can be built honestly, so
    // the formatter throws (and `runDigest` then posts nothing at all) rather
    // than handing Discord something it would reject.
    expect(() => formatDigest([item()], { maxChars: 5 })).toThrow(
      /exceeds its 5-char budget/,
    )
    expect(() =>
      formatDigest([item()], { maxChars: 5, header: '**AI/CS digest**' }),
    ).toThrow(/5-char budget/)
  })

  it('rejects a budget whose clamped value would still overflow the Discord cap', () => {
    // maxChars is clamped up to at most 2000, and a 2000 budget still emits
    // messages within the Discord limit.
    for (const m of formatDigest(
      Array.from({ length: 20 }, (_, i) =>
        item({
          id: i + 1,
          sourceUrl: `https://fixture.test/c${i}`,
          summary: 'One sentence. And another sentence.',
        }),
      ),
      { maxChars: 5000 },
    ).messages) {
      expect(m.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT)
    }
  })
})

describe('formatDigest splitting', () => {
  const longSummary =
    `${'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima '.repeat(8)}` +
    'Final sentence.'

  it('produces multiple messages for more items than fit, each numbered', () => {
    const { messages } = formatDigest(
      Array.from({ length: 20 }, (_, i) =>
        item({
          id: i + 1,
          sourceUrl: `https://fixture.test/s${i}`,
          sourceTitle: `Story ${i}`,
          summary: 'First sentence of the story. Second sentence of the story.',
        }),
      ),
      { maxChars: 400 },
    )
    expect(messages.length).toBeGreaterThan(1)
    messages.forEach((m, i) => {
      expect(m).toContain(`… (part ${i + 1}/${messages.length})`)
    })
  })

  it('adds no part label when everything fits in one message', () => {
    const { messages } = formatDigest([item()])
    expect(messages).toHaveLength(1)
    expect(messages[0]).not.toMatch(/part \d+\/\d+/)
  })

  it('splits one over-long item across messages without losing any content', () => {
    const title = 'A very long title that will not fit in a small message budget'
    const url = 'https://fixture.test/very-long-item'
    const { messages, itemCount, messageUrls } = formatDigest(
      [item({ id: 1, sourceTitle: title, sourceUrl: url, summary: longSummary })],
      { maxChars: 260 },
    )
    expect(messages.length).toBeGreaterThan(1)
    expect(itemCount).toBe(1)
    expectNoLoss(messages, title)
    expectNoLoss(messages, longSummary)
    expect(tokens(messages).has(url)).toBe(true)
    for (const m of messages) expect(m.length).toBeLessThanOrEqual(260)
    // The item is only marked posted by the message carrying its end.
    expect(messageUrls.flat()).toEqual([url])
    expect(messageUrls[messages.length - 1]).toEqual([url])
  })

  it('splits an oversized summary alongside other items with nothing lost', () => {
    const crowded = [
      item({ id: 1, sourceUrl: 'https://fixture.test/one', summary: 'One. Two.' }),
      item({
        id: 2,
        sourceTitle: 'Big one',
        sourceUrl: 'https://fixture.test/big',
        summary: longSummary,
      }),
      item({ id: 3, sourceUrl: 'https://fixture.test/three', summary: 'Three. Four.' }),
    ]
    const { messages } = formatDigest(crowded, { maxChars: 300 })
    const seen = tokens(messages)
    for (const i of crowded) {
      expect(seen.has(i.sourceUrl), `lost ${i.sourceUrl}`).toBe(true)
    }
    expectNoLoss(messages, longSummary)
    expectNoLoss(messages, 'One. Two.')
    expectNoLoss(messages, 'Three. Four.')
    for (const m of messages) expect(m.length).toBeLessThanOrEqual(300)
  })

  it('hard-splits a single unbreakable line (a very long url) losslessly', async () => {
    const url = `https://fixture.test/${'x'.repeat(400)}`
    const { messages } = formatDigest(
      [item({ id: 1, sourceUrl: url, sourceTitle: 'T', summary: 'One. Two.' })],
      { maxChars: 200 },
    )
    expect(messages.length).toBeGreaterThan(1)
    // The URL is emitted across messages: it is cut, never dropped, and the
    // pieces concatenate back to the original.
    expect(plain(messages).replace(/\n/g, '')).toContain(url)
    for (const m of messages) expect(m.length).toBeLessThanOrEqual(200)
  })

  it('never loses characters when hard-splitting an astral line', async () => {
    // 'q' appears nowhere in the URL prefix, so the count is unambiguous.
    const tail = 'q'.repeat(300)
    const url = `https://fixture.test/${'🧠'.repeat(40)}${tail}`
    const { messages } = formatDigest(
      [item({ id: 1, sourceUrl: url, sourceTitle: 'T', summary: 'One. Two.' })],
      { maxChars: 120 },
    )
    expect(messages.length).toBeGreaterThan(1)
    for (const m of messages) expect(m.length).toBeLessThanOrEqual(120)
    // Nothing dropped: every code point of the URL is represented, and no
    // surrogate was cut in half.
    const joined = Array.from(plain(messages).replace(/\n/g, ''))
    expect(joined.filter((c) => c === '🧠')).toHaveLength(40)
    expect(joined.filter((c) => c === 'q')).toHaveLength(300)
  })

  it('never splits a surrogate pair, even when hard-splitting astral text', () => {
    const url = `https://fixture.test/${'🧠'.repeat(200)}`
    const { messages } = formatDigest(
      [item({ id: 1, sourceUrl: url, sourceTitle: 'T', summary: 'One. Two.' })],
      { maxChars: 120 },
    )
    expect(messages.length).toBeGreaterThan(1)
    for (const m of messages) {
      expect(m.length).toBeLessThanOrEqual(120)
      // A lone surrogate would render as U+FFFD on Discord.
      expect(m).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
      expect(m).not.toMatch(/(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/)
    }
    // Every emoji still made it out, intact.
    const joined = plain(messages).replace(/\n/g, '')
    expect(Array.from(joined).filter((c) => c === '🧠')).toHaveLength(200)
  })
})

describe('formatDigest rendering', () => {
  it('emits title, url and summary lines and nothing else per item', () => {
    const { messages } = formatDigest([
      item({ sourceTitle: 'Ground truth title', sourceUrl: 'https://fixture.test/g' }),
    ])
    const lines = messages[0].split('\n')
    expect(lines[0]).toBe('**arXiv**')
    expect(lines[1]).toBe('Ground truth title')
    expect(lines[2]).toBe('https://fixture.test/g')
    expect(lines[3]).toBe('It is a thing. It matters.')
  })

  it('truncates a long title with an ellipsis and never invents text', () => {
    const long = 'y'.repeat(MAX_TITLE_CHARS + 50)
    const { messages, truncatedCount } = formatDigest([
      item({ sourceTitle: long, sourceUrl: 'https://fixture.test/t' }),
    ])
    const lines = messages[0].split('\n')
    expect(lines[1]).toBe(`${'y'.repeat(MAX_TITLE_CHARS)}…`)
    expect(truncatedCount).toBe(1)
    expect(messages[0]).not.toContain(long)
  })

  it('does not truncate a title at exactly the limit', () => {
    const exact = 'z'.repeat(MAX_TITLE_CHARS)
    const { messages, truncatedCount } = formatDigest([
      item({ sourceTitle: exact, sourceUrl: 'https://fixture.test/t' }),
    ])
    expect(truncatedCount).toBe(0)
    expect(messages[0]).toContain(exact)
  })

  it('uses plain-text-degradable markup: no headings, embeds or code fences', () => {
    const { messages } = formatDigest([
      item({ sourceSlug: 'arxiv', sourceTitle: 'A plain title' }),
    ])
    const text = messages.join('\n')
    expect(text).toContain('**arXiv**')
    // Only the `**Label**` heading form is used — no `#` headings of our own,
    // no code fences, and no `<url>` wrapper (both undocumented in Discord's
    // Message Formatting page, so neither is relied on).
    expect(text.split('\n').some((l) => l.startsWith('#'))).toBe(false)
    expect(text).not.toContain('```')
    expect(text).not.toContain('<https://')
    expect(NO_ITEMS_MESSAGE).toBe('No new AI/CS items were found today.')
  })

  it('leaves an untrusted title verbatim, escaping nothing and adding nothing', () => {
    const hostile = '@everyone <@&1234> <https://evil.test> ```done```'
    const { messages } = formatDigest([
      item({ sourceTitle: hostile, sourceUrl: 'https://fixture.test/h' }),
    ])
    expect(messages[0]).toContain(hostile)
  })
})

describe('digestHeader', () => {
  it('is a date heading, with no invented content', () => {
    expect(digestHeader(new Date('2026-12-11T09:30:00.000Z'))).toBe(
      '**AI/CS digest — 2026-12-11**',
    )
  })
})
