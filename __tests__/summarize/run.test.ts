import { describe, expect, it, vi } from 'vitest'
import { runSummarize } from '@/lib/summarize/run'
import type { Sql } from '@/lib/summarize/store'

const KEY = 'test-client-key-not-a-real-secret'

interface RawRow {
  id: number
  title: string
  url: string
  excerpt: string | null
  source_slug: string
}

const arxivRow: RawRow = {
  id: 1,
  title: 'A new method for planning',
  url: 'https://arxiv.org/abs/2401.00001',
  excerpt: 'We introduce a planner that scales.',
  source_slug: 'arxiv',
}

const hnRow: RawRow = {
  id: 2,
  title: 'Show HN: a small language model',
  url: 'https://fixture.test/hn/thing',
  excerpt: null,
  source_slug: 'hn',
}

const rssRow: RawRow = {
  id: 3,
  title: 'Lab ships a new model',
  url: 'https://fixture.test/blog/model',
  excerpt: 'First 500 chars of the article.',
  source_slug: 'techcrunch',
}

/** Records every query and every insert's values; selects the given rows. */
function fakeSql(rows: RawRow[] = []) {
  const queries: Array<{ text: string; values: unknown[] }> = []
  const inserts: unknown[][] = []
  const sql: Sql = async (strings, ...values) => {
    const text = strings.join('?')
    queries.push({ text, values })
    if (text.includes('FROM raw_items')) return rows as unknown as Record<string, unknown>[]
    if (text.includes('INTO summaries')) {
      inserts.push(values)
      return [{ id: inserts.length }]
    }
    return []
  }
  return { sql, queries, inserts }
}

/** A fetch that answers each request with the next scripted outcome. */
function scriptedFetch(
  script: Array<
    | { status: number; content?: unknown }
    | { reject: string }
    | { body: unknown }
  >,
) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  let i = 0
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} })
    const step = script[Math.min(i, script.length - 1)]
    i++
    if ('reject' in step) throw new Error(step.reject)
    if ('body' in step) {
      return new Response(JSON.stringify(step.body), { status: 200 })
    }
    const { status, content } = step
    if (content === undefined) return new Response('err', { status })
    return new Response(
      JSON.stringify({ choices: [{ message: { content, model: 'ECHOED-MODEL' } }] }),
      { status },
    )
  }) as unknown as typeof fetch
  return { fn, calls }
}

const ok = (content: unknown) => ({ status: 200, content })

function deps(
  rows: RawRow[],
  script: Parameters<typeof scriptedFetch>[0],
  over: Record<string, unknown> = {},
) {
  const { sql, queries, inserts } = fakeSql(rows)
  const { fn, calls } = scriptedFetch(script)
  const logger = { error: vi.fn(), log: vi.fn() }
  return {
    sql,
    queries,
    inserts,
    calls,
    logger,
    args: {
      sql,
      fetchFn: fn,
      env: { SUMMARIZER_API_KEY: KEY },
      logger,
      ...over,
    } as Parameters<typeof runSummarize>[0],
  }
}

const TWO_SENTENCES = 'It is a new method. It might matter.'
const ONE_SENTENCE = 'It is only one sentence.'
const FIVE_SENTENCES = 'One. Two. Three. Four. Five.'

describe('runSummarize', () => {
  it('summarizes both ingesters in one pass (no source filter)', async () => {
    const d = deps([arxivRow, hnRow, rssRow], [ok(TWO_SENTENCES)])
    const res = await runSummarize(d.args)
    expect(res.ok).toBe(true)
    expect(res.considered).toBe(3)
    expect(res.summarized).toBe(3)
    expect(res.failed).toBe(0)
    expect(d.inserts).toHaveLength(3)
    expect(d.queries.some((q) => q.text.includes('FROM raw_items'))).toBe(true)
    // arxiv + hn rows both went through one selection query.
    expect(d.queries.filter((q) => q.text.includes('FROM raw_items'))).toHaveLength(1)
  })

  it('isolates a failing item: batch continues, counts are right', async () => {
    const d = deps(
      [arxivRow, hnRow, rssRow],
      [ok(TWO_SENTENCES), { status: 500 }, ok(TWO_SENTENCES)],
      { models: ['m1'], maxModelAttempts: 1 },
    )
    const res = await runSummarize(d.args)
    expect(res.ok).toBe(true)
    expect(res.summarized).toBe(2)
    expect(res.failed).toBe(1)
    expect(res.errors).toHaveLength(1)
    expect(d.inserts).toHaveLength(2)
    // Items 1 and 3 still got rows.
    expect(d.inserts.map((v) => v[0])).toEqual([arxivRow.id, rssRow.id])
    expect(res.items.map((i) => i.status)).toEqual(['summarized', 'failed', 'summarized'])
  })

  it('isolates malformed responses: missing, empty and non-string content all fail', async () => {
    const noChoices = { body: {} }
    const emptyChoices = { body: { choices: [] } }
    const d = deps([arxivRow, hnRow, rssRow], [
      noChoices,
      emptyChoices,
      ok(42),
    ], { models: ['m1'], maxModelAttempts: 1 })
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(0)
    expect(res.failed).toBe(3)
    expect(d.inserts).toHaveLength(0)
    expect(res.items.every((i) => i.status === 'failed')).toBe(true)

    const d2 = deps([arxivRow], [ok('   ')], { models: ['m1'], maxModelAttempts: 1 })
    const res2 = await runSummarize(d2.args)
    expect(res2.failed).toBe(1)
    expect(d2.inserts).toHaveLength(0)
  })

  it('falls back to the next model in pool order and stores the requested id', async () => {
    const d = deps([arxivRow], [{ status: 500 }, ok(TWO_SENTENCES)], {
      models: ['m1', 'm2'],
    })
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(1)
    expect(d.calls).toHaveLength(2)
    const modelsRequested = d.calls.map(
      (c) => (JSON.parse(String(c.init.body)) as { model: string }).model,
    )
    expect(modelsRequested).toEqual(['m1', 'm2'])
    // Stored model is the requested id, not the echoed response model.
    expect(d.inserts[0][2]).toBe('m2')
    expect(res.items[0].model).toBe('m2')
  })

  it('bounds attempts by the configured budget', async () => {
    const d = deps([arxivRow], [{ status: 500 }], {
      models: ['m1', 'm2', 'm3'],
      maxModelAttempts: 2,
    })
    const res = await runSummarize(d.args)
    expect(d.calls).toHaveLength(2)
    expect(res.failed).toBe(1)
    expect(d.inserts).toHaveLength(0)
  })

  it('never attempts more models than the pool contains', async () => {
    const d = deps([arxivRow], [{ status: 500 }], {
      models: ['only'],
      maxModelAttempts: 5,
    })
    await runSummarize(d.args)
    expect(d.calls).toHaveLength(1)
  })

  it('rejects a 1-sentence summary and tries the next model', async () => {
    const d = deps([arxivRow], [ok(ONE_SENTENCE), ok(TWO_SENTENCES)], {
      models: ['m1', 'm2'],
    })
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(1)
    expect(res.failed).toBe(0)
    expect(d.calls).toHaveLength(2)
    expect(res.items[0].model).toBe('m2')
  })

  it('rejects a 5-sentence summary and tries the next model', async () => {
    const d = deps([arxivRow], [ok(FIVE_SENTENCES), ok(TWO_SENTENCES)], {
      models: ['m1', 'm2'],
    })
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(1)
    expect(d.calls).toHaveLength(2)
    expect(res.items[0].model).toBe('m2')
  })

  it('does not store an invalid summary when no model produces a valid one', async () => {
    const d = deps([arxivRow], [ok(ONE_SENTENCE)], {
      models: ['m1'],
      maxModelAttempts: 1,
    })
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(0)
    expect(res.failed).toBe(1)
    expect(d.inserts).toHaveLength(0)
    expect(res.errors[0]).toMatch(/2-4 sentences/)
  })

  it('rejects a summary citing a URL that is not the source url', async () => {
    const d = deps([arxivRow], [ok('It is a paper. See https://evil.test/x now.')], {
      models: ['m1'],
      maxModelAttempts: 1,
    })
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(0)
    expect(d.inserts).toHaveLength(0)
    expect(res.errors[0]).toMatch(/not its source/)
  })

  it('stores provenance from the raw row even when the model echoes other text', async () => {
    // The model output deliberately names nothing from the raw row.
    const modelText = 'The model wrote this. It mentions no source at all.'
    const d = deps(
      [{ ...arxivRow, title: 'REAL TITLE', url: 'https://arxiv.org/abs/2401.00001' }],
      [ok(modelText)],
      { models: ['m1'], maxModelAttempts: 1 },
    )
    const res = await runSummarize(d.args)
    expect(res.summarized).toBe(1)
    const [rawItemId, summary, model, sourceTitle, sourceUrl] = d.inserts[0]
    expect(rawItemId).toBe(arxivRow.id)
    expect(sourceTitle).toBe('REAL TITLE')
    expect(sourceUrl).toBe('https://arxiv.org/abs/2401.00001')
    expect(summary).toBe(modelText)
    expect(model).toBe('m1')
  })

  it('sends only title, url and excerpt from the raw row', async () => {
    // A slug that appears nowhere else, so a leak would be unambiguous.
    const distinctRow: RawRow = {
      id: 99,
      title: 'Distinct title',
      url: 'https://fixture.test/distinct',
      excerpt: 'Distinct excerpt.',
      source_slug: 'zslugsentinel',
    }
    const d = deps([distinctRow], [ok(TWO_SENTENCES)], { models: ['m1'] })
    await runSummarize(d.args)
    const body = JSON.parse(String(d.calls[0].init.body))
    const user = body.messages.find((m: { role: string }) => m.role === 'user')
    expect(user.content).toContain(distinctRow.title)
    expect(user.content).toContain(distinctRow.url)
    expect(user.content).toContain(distinctRow.excerpt)
    // No other raw-row field leaks into the prompt.
    expect(user.content).not.toContain(distinctRow.source_slug)
    expect(user.content).not.toContain(String(distinctRow.id))
    expect(Object.keys(body).sort()).toEqual(
      ['max_tokens', 'messages', 'model', 'temperature'].sort(),
    )
  })

  it('tells the model not to invent details for a null-excerpt item', async () => {
    const d = deps([hnRow], [ok(TWO_SENTENCES)], { models: ['m1'] })
    await runSummarize(d.args)
    const body = JSON.parse(String(d.calls[0].init.body))
    const user = body.messages.find((m: { role: string }) => m.role === 'user')
    expect(user.content).toMatch(/no excerpt was provided/i)
    expect(user.content).toMatch(/do not add details/i)
  })

  it('posts to the gateway chat-completions path with a bearer header', async () => {
    const d = deps([arxivRow], [ok(TWO_SENTENCES)], { models: ['m1'] })
    await runSummarize(d.args)
    expect(d.calls[0].url).toBe('http://127.0.0.1:8317/v1/chat/completions')
    expect(d.calls[0].init.method).toBe('POST')
    const headers = d.calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${KEY}`)
    expect(headers['Content-Type']).toBe('application/json')
  })

  it('respects a custom base url', async () => {
    const d = deps([arxivRow], [ok(TWO_SENTENCES)], {
      models: ['m1'],
      env: { SUMMARIZER_API_KEY: KEY, SUMMARIZER_BASE_URL: 'http://gw.test:9999' },
    })
    await runSummarize(d.args)
    expect(d.calls[0].url).toBe('http://gw.test:9999/v1/chat/completions')
  })

  it('never leaks the key into logs, errors or the result', async () => {
    const d = deps([arxivRow], [{ status: 401 }], {
      models: ['m1'],
      maxModelAttempts: 1,
    })
    const res = await runSummarize(d.args)
    const logged = JSON.stringify(d.logger.error.mock.calls)
    expect(logged).not.toContain(KEY)
    expect(JSON.stringify(d.logger.log.mock.calls)).not.toContain(KEY)
    expect(JSON.stringify(res)).not.toContain(KEY)
    // The HTTP error surfaces the status and endpoint only.
    expect(res.errors[0]).toMatch(/HTTP 401/)
  })

  it('fails the run (ok: false) when config is unusable, before any request', async () => {
    const d = deps([arxivRow], [ok(TWO_SENTENCES)], { env: {} })
    const res = await runSummarize(d.args)
    expect(res.ok).toBe(false)
    expect(res.errors[0]).toMatch(/SUMMARIZER_API_KEY/)
    expect(d.calls).toHaveLength(0)
  })

  it('counts a duplicate insert (row already present) as skipped, not summarized', async () => {
    const { fn } = scriptedFetch([ok(TWO_SENTENCES)])
    const sql: Sql = async (strings) => {
      const text = strings.join('?')
      if (text.includes('FROM raw_items')) {
        return [arxivRow as unknown as Record<string, unknown>]
      }
      return [] // ON CONFLICT DO NOTHING returned no row
    }
    const logger = { error: vi.fn(), log: vi.fn() }
    const res = await runSummarize({
      sql,
      fetchFn: fn,
      env: { SUMMARIZER_API_KEY: KEY },
      models: ['m1'],
      logger,
    })
    expect(res.summarized).toBe(0)
    expect(res.skipped).toBe(1)
    expect(res.failed).toBe(0)
  })

  it('reports timing bounds and emits one summary log line', async () => {
    const d = deps([arxivRow], [ok(TWO_SENTENCES)], { models: ['m1'] })
    const res = await runSummarize(d.args)
    expect(new Date(res.startedAt).getTime()).toBeLessThanOrEqual(
      new Date(res.finishedAt).getTime(),
    )
    expect(d.logger.log).toHaveBeenCalledTimes(1)
    expect(String(d.logger.log.mock.calls[0][0])).toMatch(
      /\[summarize\] ok=true considered=1 summarized=1/,
    )
  })

  it('handles an empty selection without calling any model', async () => {
    const d = deps([], [ok(TWO_SENTENCES)], { models: ['m1'] })
    const res = await runSummarize(d.args)
    expect(res.considered).toBe(0)
    expect(res.summarized).toBe(0)
    expect(d.calls).toHaveLength(0)
    expect(res.ok).toBe(true)
  })
})
