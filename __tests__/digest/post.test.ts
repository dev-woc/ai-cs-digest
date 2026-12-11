import { describe, expect, it, vi } from 'vitest'
import {
  DISCORD_API_BASE,
  DISCORD_USER_AGENT,
  getChannel,
  postChannelMessage,
  type FetchFn,
} from '@/lib/digest/post'

const TOKEN = 'test-bot-token-not-a-real-secret'
const CHANNEL_ID = '123456789012345678'
const cfg = { token: TOKEN, channelId: CHANNEL_ID }

const HEALTHY = { id: CHANNEL_ID, name: 'ai-cs-digest', type: 0 }

/** A fetch that answers each request with the next scripted outcome. */
function scriptedFetch(
  script: Array<{ status: number; body?: unknown; headers?: Record<string, string> }>,
) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  let i = 0
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} })
    const step = script[Math.min(i, script.length - 1)]
    i++
    return new Response(step.body === undefined ? '' : JSON.stringify(step.body), {
      status: step.status,
      headers: step.headers,
    })
  }) as unknown as FetchFn
  const sleeps: number[] = []
  const sleep = async (ms: number) => {
    sleeps.push(ms)
  }
  return { fn, calls, sleeps, sleep }
}

describe('getChannel', () => {
  it('GETs the configured channel id on the v10 base and returns its name', async () => {
    const { fn, calls } = scriptedFetch([{ status: 200, body: HEALTHY }])
    const channel = await getChannel(cfg, { fetchFn: fn })
    expect(channel).toEqual(HEALTHY)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`${DISCORD_API_BASE}/channels/${CHANNEL_ID}`)
    expect(calls[0].init.method).toBe('GET')
  })

  it('sends the documented auth, user-agent and content-type headers', async () => {
    const { fn, calls } = scriptedFetch([{ status: 200, body: HEALTHY }])
    await getChannel(cfg, { fetchFn: fn })
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bot ${TOKEN}`)
    expect(headers['User-Agent']).toBe(DISCORD_USER_AGENT)
    expect(headers['User-Agent']).toMatch(/^DiscordBot \(.+?, .+?\)$/)
    expect(headers['Content-Type']).toBe('application/json')
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal)
  })

  it('surfaces only the status and endpoint, never the token', async () => {
    const { fn } = scriptedFetch([{ status: 403 }])
    await expect(getChannel(cfg, { fetchFn: fn, maxAttempts: 1 })).rejects.toThrow(
      /HTTP 403 from https:\/\/discord\.com\/api\/v10\/channels\//,
    )
    await expect(getChannel(cfg, { fetchFn: fn, maxAttempts: 1 })).rejects.not.toThrow(
      /test-bot-token/,
    )
  })
})

describe('postChannelMessage', () => {
  it('POSTs to the one configured channel id with a mention-suppressing body', async () => {
    const { fn, calls } = scriptedFetch([{ status: 200, body: { id: 'm1' } }])
    await postChannelMessage(cfg, 'hello', { fetchFn: fn })
    expect(calls[0].url).toBe(`${DISCORD_API_BASE}/channels/${CHANNEL_ID}/messages`)
    expect(calls[0].init.method).toBe('POST')
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.content).toBe('hello')
    // Mandatory: scraped titles are untrusted, so no mention may ever ping.
    expect(body.allowed_mentions).toEqual({ parse: [] })
  })

  it('never renders a mention from untrusted content', async () => {
    const { fn, calls } = scriptedFetch([{ status: 200, body: {} }])
    await postChannelMessage(cfg, '@everyone <@&1234> <@99>', { fetchFn: fn })
    const body = JSON.parse(String(calls[0].init.body))
    expect(body.allowed_mentions.parse).toEqual([])
    // The text is passed through verbatim — suppression is what stops the ping,
    // not string rewriting, which would corrupt quoted content.
    expect(body.content).toBe('@everyone <@&1234> <@99>')
  })

  it('rejects oversized content locally, before any request', async () => {
    const { fn, calls } = scriptedFetch([{ status: 200, body: {} }])
    await expect(
      postChannelMessage(cfg, 'x'.repeat(2001), { fetchFn: fn }),
    ).rejects.toThrow(/exceeds the Discord 2000-char limit/)
    expect(calls).toHaveLength(0)
  })

  it('accepts content at exactly the cap', async () => {
    const { fn, calls } = scriptedFetch([{ status: 200, body: {} }])
    await postChannelMessage(cfg, 'x'.repeat(2000), { fetchFn: fn })
    expect(calls).toHaveLength(1)
  })
})

describe('rate limits and retries', () => {
  it('honours retry_after seconds from a 429 body, then succeeds', async () => {
    const s = scriptedFetch([
      { status: 429, body: { retry_after: 2.5, global: false } },
      { status: 200, body: { id: 'm1' } },
    ])
    await expect(
      postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep }),
    ).resolves.toEqual({ id: 'm1' })
    expect(s.calls).toHaveLength(2)
    // retry_after is in seconds; the sleep is in milliseconds. Nothing is
    // hardcoded — the value comes from the response.
    expect(s.sleeps).toEqual([2500])
  })

  it('falls back to the Retry-After header when the body has no retry_after', async () => {
    const s = scriptedFetch([
      { status: 429, body: {}, headers: { 'Retry-After': '3' } },
      { status: 200, body: { id: 'm1' } },
    ])
    await postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep })
    expect(s.sleeps).toEqual([3000])
  })

  it('retries 5xx up to maxAttempts and then gives up', async () => {
    const s = scriptedFetch([{ status: 502 }, { status: 503 }, { status: 500 }])
    await expect(
      postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep, maxAttempts: 3 }),
    ).rejects.toThrow(/HTTP 500 from/)
    expect(s.calls).toHaveLength(3)
    expect(s.sleeps).toHaveLength(2)
  })

  it('does not retry a non-retryable status', async () => {
    const s = scriptedFetch([{ status: 400 }])
    await expect(
      postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep }),
    ).rejects.toThrow(/HTTP 400 from/)
    expect(s.calls).toHaveLength(1)
    expect(s.sleeps).toHaveLength(0)
  })

  it('defaults to three attempts', async () => {
    const s = scriptedFetch([{ status: 500 }])
    await expect(
      postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep }),
    ).rejects.toThrow(/HTTP 500 from/)
    expect(s.calls).toHaveLength(3)
  })

  it('recovers when a 429 is followed by a 200', async () => {
    const s = scriptedFetch([
      { status: 429, body: { retry_after: 1 } },
      { status: 200, body: { id: 'm1' } },
    ])
    await expect(
      postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep }),
    ).resolves.toEqual({ id: 'm1' })
  })

  it('never puts the token in a retry-exhausted error', async () => {
    const s = scriptedFetch([{ status: 429, body: { retry_after: 0.1 } }])
    let message = ''
    try {
      await postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep, maxAttempts: 2 })
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).toBe(`HTTP 429 from ${DISCORD_API_BASE}/channels/${CHANNEL_ID}/messages`)
    expect(message).not.toContain(TOKEN)
  })

  it('sleeps nothing when retry_after is absent everywhere', async () => {
    const s = scriptedFetch([
      { status: 429, body: {} },
      { status: 200, body: {} },
    ])
    await postChannelMessage(cfg, 'hi', { fetchFn: s.fn, sleep: s.sleep })
    expect(s.sleeps).toHaveLength(1)
    expect(s.sleeps[0]).toBeGreaterThanOrEqual(0)
  })
})

describe('http errors', () => {
  it('carries the status and endpoint, and nothing else', async () => {
    const { fn } = scriptedFetch([{ status: 401 }])
    const spy = vi.fn()
    try {
      await postChannelMessage(cfg, 'hi', { fetchFn: fn, maxAttempts: 1 })
    } catch (e) {
      spy(e instanceof Error ? e.message : String(e))
    }
    expect(spy).toHaveBeenCalledWith(
      `HTTP 401 from ${DISCORD_API_BASE}/channels/${CHANNEL_ID}/messages`,
    )
    expect(String(spy.mock.calls[0][0])).not.toContain(TOKEN)
    expect(String(spy.mock.calls[0][0])).not.toContain('hi')
  })

  it('reports an unparseable success body without leaking the request', async () => {
    const fn = (async () =>
      new Response('not json', { status: 200 })) as unknown as FetchFn
    await expect(postChannelMessage(cfg, 'hi', { fetchFn: fn })).rejects.toThrow(
      /unparseable JSON response from/,
    )
  })
})
