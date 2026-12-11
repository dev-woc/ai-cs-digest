/**
 * Thin client for the Discord REST API (v10).
 *
 * Contract (see lib/digest/README.md and the docs pages linked there):
 *   GET  https://discord.com/api/v10/channels/{channel.id}
 *   POST https://discord.com/api/v10/channels/{channel.id}/messages
 *   Authorization: Bot {token}
 *   User-Agent: DiscordBot (https://github.com/dev-woc/ai-cs-digest, 0.1)
 *   Content-Type: application/json
 *   {"content": "...", "allowed_mentions": {"parse": []}}
 */

import { DISCORD_CONTENT_LIMIT } from './format'

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>

/** Unversioned base is `https://discord.com/api`; available versions are 10 and 9. */
export const DISCORD_API_BASE = 'https://discord.com/api/v10'

/**
 * Discord requires a User-Agent shaped `DiscordBot ($url, $versionNumber)` and
 * says "requests lacking a valid User Agent may be blocked and return a
 * Cloudflare error". Note this is deliberately *not* the `USER_AGENT` in
 * `lib/ingest/types.ts`, which is shaped for feed servers, not Discord.
 */
export const DISCORD_USER_AGENT =
  'DiscordBot (https://github.com/dev-woc/ai-cs-digest, 0.1)'

export const REQUEST_TIMEOUT_MS = 15_000
export const DEFAULT_MAX_ATTEMPTS = 3

/**
 * Discord's cap on `content`, re-exported from `format.ts` so there is exactly
 * one definition. Guarded client-side before any request goes out.
 */
export const CONTENT_LIMIT = DISCORD_CONTENT_LIMIT

export interface DiscordConfig {
  token: string
  channelId: string
}

export interface ChannelInfo {
  id: string
  name: string
  type: number
}

export interface RequestOptions {
  fetchFn?: FetchFn
  timeoutMs?: number
  /** Injected so tests never actually wait out a rate limit. */
  sleep?: (ms: number) => Promise<void>
  maxAttempts?: number
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function headers(cfg: DiscordConfig): Record<string, string> {
  return {
    // Docs: `Authorization: TOKEN_TYPE TOKEN`, and for a bot the type is
    // literally `Bot` — e.g. `Authorization: Bot MTk4NjIyNDgzNDcxOTI1MjQ4...`.
    Authorization: `Bot ${cfg.token}`,
    'User-Agent': DISCORD_USER_AGENT,
    'Content-Type': 'application/json',
  }
}

/** `GET /channels/{channel.id}` — used only to verify the destination channel. */
export async function getChannel(
  cfg: DiscordConfig,
  opts: RequestOptions = {},
): Promise<ChannelInfo> {
  const endpoint = `${DISCORD_API_BASE}/channels/${cfg.channelId}`
  return request<ChannelInfo>(cfg, endpoint, { method: 'GET' }, opts)
}

/**
 * `POST /channels/{channel.id}/messages`.
 *
 * `allowed_mentions: { parse: [] }` is mandatory: titles and summaries come from
 * scraped third-party content, and a `@everyone` or `<@&role>` inside one must
 * never ping the server. Suppressing all mention parsing is the only safe
 * setting for untrusted text — no mention in the digest is ever intended.
 */
export async function postChannelMessage(
  cfg: DiscordConfig,
  content: string,
  opts: RequestOptions = {},
): Promise<unknown> {
  if (content.length > CONTENT_LIMIT) {
    // Fail locally rather than earn a 400 (error 50035, "Invalid form body").
    throw new Error(
      `message content of ${content.length} chars exceeds the Discord ${CONTENT_LIMIT}-char limit`,
    )
  }
  const endpoint = `${DISCORD_API_BASE}/channels/${cfg.channelId}/messages`
  return request<unknown>(
    cfg,
    endpoint,
    {
      method: 'POST',
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    },
    opts,
  )
}

async function request<T>(
  cfg: DiscordConfig,
  endpoint: string,
  init: { method: string; body?: string },
  opts: RequestOptions,
): Promise<T> {
  const fetchFn = opts.fetchFn ?? (fetch as FetchFn)
  const sleep = opts.sleep ?? defaultSleep
  const maxAttempts = Math.max(opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS, 1)

  for (let attempt = 1; ; attempt++) {
    const res = await fetchFn(endpoint, {
      method: init.method,
      headers: headers(cfg),
      body: init.body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? REQUEST_TIMEOUT_MS),
    })

    if (res.ok) {
      try {
        return (await res.json()) as T
      } catch {
        throw new Error(`unparseable JSON response from ${endpoint}`)
      }
    }

    const retryable = res.status === 429 || res.status >= 500
    if (!retryable || attempt >= maxAttempts) {
      // Status + endpoint only — the token never appears in an error.
      throw new Error(`HTTP ${res.status} from ${endpoint}`)
    }

    await sleep(await backoffMs(res))
  }
}

/**
 * Honours Discord's rate-limit response rather than guessing: the 429 body's
 * `retry_after` ("number of seconds to wait"), falling back to the `Retry-After`
 * header. Limits "should not be hard coded"; nothing here is.
 */
async function backoffMs(res: Response): Promise<number> {
  let retryAfter: number | undefined
  try {
    const body = (await res.json()) as { retry_after?: unknown }
    if (typeof body?.retry_after === 'number') retryAfter = body.retry_after
  } catch {
    // A 429/5xx with no JSON body falls through to the header below.
  }
  if (retryAfter === undefined) {
    const header = res.headers?.get?.('Retry-After')
    if (header !== null && header !== undefined && header !== '') {
      const seconds = Number(header)
      if (Number.isFinite(seconds) && seconds >= 0) retryAfter = seconds
    }
  }
  return Math.max((retryAfter ?? 1) * 1000, 0)
}
