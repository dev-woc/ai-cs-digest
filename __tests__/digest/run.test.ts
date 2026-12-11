import { describe, expect, it, vi } from 'vitest'
import { runDigest } from '@/lib/digest/run'
import { NO_ITEMS_MESSAGE } from '@/lib/digest/format'
import { DISCORD_API_BASE } from '@/lib/digest/post'
import type { Sql } from '@/lib/digest/store'

const TOKEN = 'test-bot-token-not-a-real-secret'
const CHANNEL_ID = '123456789012345678'
const ENV = {
  DISCORD_BOT_TOKEN: TOKEN,
  DISCORD_CHANNEL_ID: CHANNEL_ID,
  DISCORD_CHANNEL_NAME: 'ai-cs-digest',
}

interface Row {
  id: number
  summary: string
  source_title: string
  source_url: string
  created_at: string
  source_slug: string
}

function row(over: Partial<Row> = {}): Row {
  return {
    id: 1,
    summary: 'It is a thing. It matters.',
    source_title: 'A title',
    source_url: 'https://fixture.test/a',
    created_at: '2026-12-11T08:00:00.000Z',
    source_slug: 'arxiv',
    ...over,
  }
}

/** Records every query; returns the given selection rows for the SELECT. */
function fakeSql(rows: Row[] = []) {
  const queries: Array<{ text: string; values: unknown[] }> = []
  const sql: Sql = async (strings, ...values) => {
    const text = strings.join('?')
    queries.push({ text, values })
    if (text.includes('FROM summaries')) {
      return rows as unknown as Record<string, unknown>[]
    }
    if (text.includes('UPDATE seen_items')) {
      // values[0] is `posted_at`, values[1] is the url array.
      const urls = values[1] as string[]
      return urls.map((_, i) => ({ id: i + 1 })) as Record<string, unknown>[]
    }
    return []
  }
  const selects = () => queries.filter((q) => q.text.includes('FROM summaries'))
  const updates = () => queries.filter((q) => q.text.includes('UPDATE seen_items'))
  /** The URLs each UPDATE was asked to stamp. */
  const markedUrls = () =>
    updates().map((q) => q.values[1] as string[])
  return { sql, queries, selects, updates, markedUrls }
}

interface Step {
  status: number
  body?: unknown
}

/** Answers each request in turn; the last step repeats if the script runs out. */
function scriptedFetch(script: Step[]) {
  const calls: Array<{ url: string; method: string; body: unknown }> = []
  let i = 0
  const fn = (async (url: string, init?: RequestInit) => {
    const step = script[Math.min(i, script.length - 1)]
    i++
    calls.push({
      url,
      method: String(init?.method),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    })
    return new Response(step.body === undefined ? '' : JSON.stringify(step.body), {
      status: step.status,
    })
  }) as unknown as typeof fetch
  const sleeps: number[] = []
  return {
    fn,
    calls,
    sleeps,
    sleep: async (ms: number) => {
      sleeps.push(ms)
    },
    posts: () => calls.filter((c) => c.method === 'POST'),
    gets: () => calls.filter((c) => c.method === 'GET'),
  }
}

const channelOk: Step = { status: 200, body: { id: CHANNEL_ID, name: 'ai-cs-digest', type: 0 } }
const postedOk: Step = { status: 200, body: { id: 'message-1' } }

function deps(
  rows: Row[],
  script: Step[] = [channelOk, postedOk],
  over: Record<string, unknown> = {},
) {
  const { sql, queries, selects, updates, markedUrls } = fakeSql(rows)
  const f = scriptedFetch(script)
  const logger = { error: vi.fn(), log: vi.fn() }
  return {
    sql,
    queries,
    selects,
    updates,
    markedUrls,
    calls: f.calls,
    posts: f.posts,
    gets: f.gets,
    logger,
    args: {
      sql,
      fetchFn: f.fn,
      env: ENV,
      logger,
      sleep: f.sleep,
      ...over,
    } as Parameters<typeof runDigest>[0],
  }
}

function sentContents(d: { posts: () => Array<{ body: unknown }> }): string[] {
  return d.posts().map((c) => (c.body as { content: string }).content)
}

const twoItems = [
  row({ id: 1, source_url: 'https://fixture.test/1', source_title: 'One' }),
  row({ id: 2, source_url: 'https://fixture.test/2', source_title: 'Two' }),
]

describe('runDigest happy path', () => {
  it('formats, verifies the channel, posts, and marks what went out', async () => {
    const d = deps(twoItems)
    const res = await runDigest(d.args)
    expect(res.ok).toBe(true)
    expect(res.itemCount).toBe(2)
    expect(res.messages).toHaveLength(1)
    expect(res.posted).toBe(1)
    expect(res.markedPosted).toBe(2)
    expect(res.errors).toEqual([])

    // Channel verification hit the configured id; the post hit its messages route.
    expect(d.gets()[0].url).toBe(`${DISCORD_API_BASE}/channels/${CHANNEL_ID}`)
    expect(d.posts()[0].url).toBe(
      `${DISCORD_API_BASE}/channels/${CHANNEL_ID}/messages`,
    )
  })

  it('marks each multi-message batch per message, not all at the end', async () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row({
        id: i + 1,
        source_url: `https://fixture.test/${i}`,
        source_title: `Story ${i}`,
        summary: 'First sentence of the story. Second sentence of the story.',
      }),
    )
    const d = deps(rows, [channelOk, postedOk], {
      env: { ...ENV, DIGEST_MAX_CHARS: '400' },
    })
    const res = await runDigest(d.args)
    expect(res.ok).toBe(true)
    expect(res.posted).toBeGreaterThan(1)
    expect(res.messages).toHaveLength(res.posted)
    // One UPDATE per message that carried URLs — the marking is interleaved
    // with the sending, not deferred to the end.
    expect(d.updates()).toHaveLength(res.posted)
    // Every selected URL is accounted for exactly once across the updates.
    const allMarked = d.markedUrls().flat()
    expect(new Set(allMarked).size).toBe(allMarked.length)
    expect(allMarked.sort()).toEqual(rows.map((r) => r.source_url).sort())
    expect(d.selects()[0].values).toContain(100)
  })

  it('uses the configured lookback window and item cap', async () => {
    const d = deps(twoItems, [channelOk, postedOk], {
      env: { ...ENV, DIGEST_LOOKBACK_HOURS: '48', DIGEST_MAX_ITEMS: '7' },
    })
    await runDigest(d.args)
    const values = d.selects()[0].values
    expect(values).toContain(7)
    const since = values[0] as Date
    expect(since).toBeInstanceOf(Date)
    expect(Date.now() - since.getTime()).toBeGreaterThan(47 * 3_600_000)
    expect(Date.now() - since.getTime()).toBeLessThan(49 * 3_600_000)
  })

  it('POSTs only to the configured channel id, from config alone', async () => {
    const d = deps(twoItems)
    await runDigest(d.args)
    expect(d.calls.length).toBeGreaterThan(0)
    for (const call of d.calls) {
      expect(call.url).toMatch(
        new RegExp(`^${DISCORD_API_BASE}/channels/${CHANNEL_ID}(/messages)?$`),
      )
    }
    expect(d.posts().map((c) => c.url)).toEqual([
      `${DISCORD_API_BASE}/channels/${CHANNEL_ID}/messages`,
    ])
  })

  it('opens with a dated header', async () => {
    const d = deps(twoItems, [channelOk, postedOk], {
      now: () => new Date('2026-12-11T09:00:00.000Z'),
    })
    const res = await runDigest(d.args)
    expect(res.messages[0].startsWith('**AI/CS digest — 2026-12-11**')).toBe(true)
  })

  it('keeps the header and part labels inside the budget on a long digest', async () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row({
        id: i + 1,
        source_url: `https://fixture.test/${i}`,
        source_title: `Story ${i}`,
        summary: 'First sentence of the story. Second sentence of the story.',
      }),
    )
    const d = deps(rows, [channelOk, postedOk], {
      env: { ...ENV, DIGEST_MAX_CHARS: '400' },
    })
    const res = await runDigest(d.args)
    expect(res.messages.length).toBeGreaterThan(1)
    for (const m of res.messages) {
      expect(m.length).toBeLessThanOrEqual(400)
      expect(m.startsWith('**AI/CS digest — ')).toBe(true)
      expect(m).toMatch(/^… \(part \d+\/\d+\)\n/m)
    }
    // Every message that went out is within Discord's hard cap too.
    for (const content of sentContents(d)) {
      expect(content.length).toBeLessThanOrEqual(2000)
    }
  })

  it('uses a different channel id only when config says so', async () => {
    const other = '999888777666555444'
    const d = deps(twoItems, [channelOk, postedOk], {
      env: { ...ENV, DISCORD_CHANNEL_ID: other, DISCORD_CHANNEL_NAME: 'ai-cs-digest' },
    })
    await runDigest(d.args)
    expect(d.calls.every((c) => c.url.includes(other))).toBe(true)
    expect(d.calls.every((c) => !c.url.includes(CHANNEL_ID))).toBe(true)
  })
})

describe('runDigest fallback', () => {
  it('posts exactly one NO_ITEMS_MESSAGE and marks nothing when nothing is selected', async () => {
    const d = deps([])
    const res = await runDigest(d.args)
    expect(res.ok).toBe(true)
    expect(res.itemCount).toBe(0)
    expect(res.messages).toEqual([NO_ITEMS_MESSAGE])
    expect(res.posted).toBe(1)
    expect(res.markedPosted).toBe(0)
    expect(d.posts()).toHaveLength(1)
    expect(sentContents(d)).toEqual([NO_ITEMS_MESSAGE])
    expect(d.updates()).toHaveLength(0)
  })

  it('never synthesises an item from anything but the selected rows', async () => {
    const d = deps([])
    const res = await runDigest(d.args)
    expect(res.messages).toHaveLength(1)
    for (const content of sentContents(d)) {
      expect(content).toBe(NO_ITEMS_MESSAGE)
    }
    expect(res.itemCount).toBe(0)
  })

  it('still verifies the channel name before the fallback message', async () => {
    const d = deps([], [{ status: 200, body: { id: CHANNEL_ID, name: 'general', type: 0 } }])
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(d.posts()).toHaveLength(0)
  })
})

describe('runDigest channel guard', () => {
  it('refuses, and posts nothing, when the channel name does not match', async () => {
    const d = deps(twoItems, [
      { status: 200, body: { id: CHANNEL_ID, name: 'wrong-channel', type: 0 } },
    ])
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(res.posted).toBe(0)
    expect(d.posts()).toHaveLength(0)
    expect(res.errors[0]).toMatch(/refusing to post/)
    expect(res.errors[0]).toContain('wrong-channel')
    expect(res.errors[0]).toContain('ai-cs-digest')
  })

  it('honours a custom DISCORD_CHANNEL_NAME as the expected name', async () => {
    const d = deps(twoItems, [
      { status: 200, body: { id: CHANNEL_ID, name: 'ai-cs-digest', type: 0 } },
    ], { env: { ...ENV, DISCORD_CHANNEL_NAME: 'digest-test' } })
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(d.posts()).toHaveLength(0)
  })

  it('refuses when the channel cannot be read at all', async () => {
    const d = deps(twoItems, [{ status: 404 }])
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(d.posts()).toHaveLength(0)
    expect(res.errors[0]).toMatch(/HTTP 404 from/)
  })
})

describe('runDigest failure honesty', () => {
  it('fails with ok: false on bad config and posts nothing, including no fallback', async () => {
    const d = deps(twoItems, [channelOk, postedOk], { env: {} })
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(res.posted).toBe(0)
    expect(d.calls).toHaveLength(0)
    expect(sentContents(d)).not.toContain(NO_ITEMS_MESSAGE)
    expect(res.errors[0]).toMatch(/DISCORD_BOT_TOKEN/)
  })

  it('fails with ok: false when selection throws, and sends no fallback', async () => {
    const sql: Sql = async () => {
      throw new Error('database unreachable')
    }
    const f = scriptedFetch([channelOk, postedOk])
    const logger = { error: vi.fn(), log: vi.fn() }
    const res = await runDigest({
      sql,
      fetchFn: f.fn,
      env: ENV,
      logger,
      sleep: f.sleep,
    })
    expect(res.ok).toBe(false)
    expect(res.errors[0]).toMatch(/database unreachable/)
    expect(f.calls).toHaveLength(0)
    expect(res.messages).toEqual([])
  })

  it('fails closed when formatting throws, posting nothing at all', async () => {
    // DIGEST_MAX_CHARS is clamped to >= 1, so a tiny budget reaches the
    // formatter and makes it refuse rather than emit an over-long message.
    const d = deps(twoItems, [channelOk, postedOk], {
      env: { ...ENV, DIGEST_MAX_CHARS: '5' },
    })
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(res.posted).toBe(0)
    expect(res.errors[0]).toMatch(/budget/)
    expect(d.calls).toHaveLength(0)
  })

  it('does not post the fallback when a post fails mid-batch', async () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row({
        id: i + 1,
        source_url: `https://fixture.test/${i}`,
        source_title: `Story ${i}`,
        summary: 'First sentence here. Second sentence here.',
      }),
    )
    const d = deps(rows, [channelOk, postedOk, postedOk, { status: 400 }], {
      env: { ...ENV, DIGEST_MAX_CHARS: '400' },
    })
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    // Two succeeded, then the third was rejected with a non-retryable 400.
    expect(res.posted).toBe(2)
    expect(d.posts()).toHaveLength(3)
    expect(res.errors[0]).toMatch(/HTTP 400 from/)
    for (const content of sentContents(d)) {
      expect(content).not.toBe(NO_ITEMS_MESSAGE)
    }
  })

  it('marks only the messages that actually went out', async () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row({
        id: i + 1,
        source_url: `https://fixture.test/${i}`,
        source_title: `Story ${i}`,
        summary: 'First sentence here. Second sentence here.',
      }),
    )
    const d = deps(rows, [channelOk, postedOk, postedOk, { status: 400 }], {
      env: { ...ENV, DIGEST_MAX_CHARS: '400' },
    })
    const res = await runDigest(d.args)
    // The failed POST is still a call that was made; `posted` counts successes.
    const attempted = d.posts().length
    expect(res.posted).toBe(attempted - 1)
    expect(d.updates()).toHaveLength(res.posted)
    const marked = new Set(d.markedUrls().flat())
    // At most the URLs belonging to the un-sent messages remain unmarked, so a
    // re-run retries only those rather than the whole digest.
    expect(marked.size).toBeGreaterThan(0)
    expect(marked.size).toBeLessThan(rows.length)
  })

  it('keeps the token out of every log line, error and returned field', async () => {
    const d = deps(twoItems, [{ status: 401 }])
    const res = await runDigest(d.args)
    expect(res.ok).toBe(false)
    expect(JSON.stringify(res)).not.toContain(TOKEN)
    expect(JSON.stringify(d.logger.error.mock.calls)).not.toContain(TOKEN)
    expect(JSON.stringify(d.logger.log.mock.calls)).not.toContain(TOKEN)
    expect(JSON.stringify(d.calls)).not.toContain(TOKEN)
    expect(res.errors.join(' ')).not.toContain(TOKEN)
  })

  it('never logs the token on the happy path either', async () => {
    const d = deps(twoItems)
    const res = await runDigest(d.args)
    expect(JSON.stringify(res)).not.toContain(TOKEN)
    expect(JSON.stringify(d.logger.log.mock.calls)).not.toContain(TOKEN)
    expect(JSON.stringify(d.logger.error.mock.calls)).not.toContain(TOKEN)
  })
})

describe('runDigest dry run', () => {
  it('returns the formatted messages without any channel lookup, post or marking', async () => {
    const d = deps(twoItems)
    const res = await runDigest({ ...d.args, dryRun: true })
    expect(res.ok).toBe(true)
    expect(res.messages).toHaveLength(1)
    expect(res.itemCount).toBe(2)
    expect(res.posted).toBe(0)
    expect(res.markedPosted).toBe(0)
    expect(d.calls).toHaveLength(0)
    expect(d.updates()).toHaveLength(0)
    // The selection still ran, so the preview is the real one.
    expect(d.selects()).toHaveLength(1)
  })

  it('previews the fallback too, without posting it', async () => {
    const d = deps([])
    const res = await runDigest({ ...d.args, dryRun: true })
    expect(res.messages).toEqual([NO_ITEMS_MESSAGE])
    expect(res.posted).toBe(0)
    expect(d.calls).toHaveLength(0)
  })

  it('still fails on bad config', async () => {
    const d = deps(twoItems, [], { env: {} })
    const res = await runDigest({ ...d.args, dryRun: true })
    expect(res.ok).toBe(false)
    expect(res.errors[0]).toMatch(/DISCORD_BOT_TOKEN/)
  })
})

describe('runDigest reporting', () => {
  it('returns timing bounds and one summary log line', async () => {
    const d = deps(twoItems)
    const res = await runDigest(d.args)
    expect(new Date(res.startedAt).getTime()).toBeLessThanOrEqual(
      new Date(res.finishedAt).getTime(),
    )
    const lines = d.logger.log.mock.calls.map((c) => String(c[0]))
    const summary = lines.find((l) => l.startsWith('[digest] ok='))
    expect(summary).toMatch(
      /\[digest\] ok=true items=2 messages=1 posted=1 errors=0/,
    )
  })

  it('is idempotent: a second run in the same window selects nothing', async () => {
    // The fake DB models the real filter: rows already stamped posted_at drop
    // out of the selection.
    const posted = new Set<string>()
    const sql: Sql = async (strings, ...values) => {
      const text = strings.join('?')
      if (text.includes('FROM summaries')) {
        return twoItems
          .filter((r) => !posted.has(r.source_url))
          .map((r) => r as unknown as Record<string, unknown>)
      }
      if (text.includes('UPDATE seen_items')) {
        const urls = values[1] as string[]
        for (const url of urls) posted.add(url)
        return urls.map((_, i) => ({ id: i + 1 }))
      }
      return []
    }
    // Two runs, so the channel lookup is scripted twice.
    const f = scriptedFetch([channelOk, postedOk, channelOk, postedOk])
    const logger = { error: vi.fn(), log: vi.fn() }
    const args = { sql, fetchFn: f.fn, env: ENV, logger, sleep: f.sleep }

    const first = await runDigest(args)
    expect(first.itemCount).toBe(2)
    expect(first.posted).toBe(1)

    const second = await runDigest(args)
    expect(second.itemCount).toBe(0)
    expect(second.messages).toEqual([NO_ITEMS_MESSAGE])
    expect(second.markedPosted).toBe(0)
    // Nothing was left unposted, so the second run sent only the fallback.
    expect(second.posted).toBe(1)
  })

  it('only ever marks URLs with posted_at still NULL', async () => {
    const d = deps(twoItems)
    await runDigest(d.args)
    expect(d.updates()).not.toHaveLength(0)
    for (const u of d.updates()) {
      expect(u.text).toMatch(/posted_at IS NULL/)
    }
  })

  it('attributes an item to the message that carries its end', async () => {
    const longUrl = 'https://fixture.test/long'
    const d = deps(
      [
        row({
          id: 1,
          source_url: longUrl,
          source_title: 'Long',
          summary: 'words '.repeat(300),
        }),
      ],
      [channelOk, postedOk, postedOk, postedOk],
      { env: { ...ENV, DIGEST_MAX_CHARS: '260' } },
    )
    const res = await runDigest(d.args)
    expect(res.posted).toBeGreaterThan(1)
    // The item is marked exactly once, and only once its final piece has gone
    // out — so a mid-split failure re-sends the item rather than losing it.
    expect(res.markedPosted).toBe(1)
    expect(d.updates()).toHaveLength(1)
    expect(d.markedUrls()[0]).toEqual([longUrl])
    expect(res.messages[res.messages.length - 1]).toContain('words')
  })

  it('marks the URLs before the next message is sent', async () => {
    // Interleaving is what bounds duplicate risk: an UPDATE must land between
    // the POST it follows and the POST after it.
    const events: string[] = []
    const sql: Sql = async (strings, ...values) => {
      const text = strings.join('?')
      if (text.includes('FROM summaries')) {
        events.push('select')
        return Array.from({ length: 20 }, (_, i) => ({
          id: i + 1,
          summary: 'First sentence here. Second sentence here.',
          source_title: `Story ${i}`,
          source_url: `https://fixture.test/${i}`,
          created_at: '2026-12-11T08:00:00.000Z',          source_slug: 'arxiv',
        })) as Record<string, unknown>[]
      }
      if (text.includes('UPDATE seen_items')) {
        events.push('update')
        return (values[1] as string[]).map((_, i) => ({ id: i + 1 }))
      }
      return []
    }
    const f = scriptedFetch([channelOk, postedOk])
    const inner = f.fn
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') events.push('post')
      return inner(url, init)
    }) as unknown as typeof fetch
    const res = await runDigest({
      sql,
      fetchFn,
      env: { ...ENV, DIGEST_MAX_CHARS: '400' },
      logger: { error: vi.fn(), log: vi.fn() },
      sleep: f.sleep,
    })
    expect(res.posted).toBeGreaterThan(1)
    const firstUpdate = events.indexOf('update')
    const lastPost = events.lastIndexOf('post')
    expect(firstUpdate).toBeGreaterThan(-1)
    expect(firstUpdate).toBeLessThan(lastPost)
  })
})
