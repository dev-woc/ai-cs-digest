/**
 * Digest configuration, read from the environment.
 *
 * Like `getSummarizerConfig` in `lib/summarize/config.ts` and `getDatabaseUrl`
 * in `lib/db.ts`, env vars are read *at call time* — never at module scope — so
 * `next build` in CI succeeds with no env vars set.
 */

import {
  DEFAULT_MAX_CHARS,
  DISCORD_CONTENT_LIMIT,
} from './format'

export { DEFAULT_MAX_CHARS, DISCORD_CONTENT_LIMIT }

/** Channel the digest is posted to. Also the fail-closed name guard below. */
export const DEFAULT_CHANNEL_NAME = 'ai-cs-digest'

export const DEFAULT_LOOKBACK_HOURS = 24
export const DEFAULT_MAX_ITEMS = 100

export interface DigestConfig {
  /** Bot token. Deployment secret; never logged, never returned in an error. */
  token: string
  /** Target channel snowflake. The *only* channel id the codebase knows. */
  channelId: string
  /** Expected channel name; the run refuses to post if it doesn't match. */
  channelName: string
  /** Per-message character budget, `1..2000`. */
  maxChars: number
  /** Lookback window for "today", in hours. */
  lookbackHours: number
  /** Upper bound on summaries considered per run. */
  maxItems: number
}

/**
 * Reuses the `positiveInt` style from `lib/summarize/config.ts`: an unset,
 * blank, non-numeric or out-of-range value silently falls back to the default.
 */
function positiveInt(
  raw: string | undefined,
  fallback: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > max) return fallback
  return n
}

export function getDigestConfig(
  env: Record<string, string | undefined> = process.env,
): DigestConfig {
  const token = env.DISCORD_BOT_TOKEN
  if (!token || token.trim() === '') {
    throw new Error(
      'DISCORD_BOT_TOKEN is not set. Copy env.example to .env.local and add the ' +
        'bot token used for #ai-cs-digest (see lib/digest/README.md). Never commit ' +
        'this value.',
    )
  }
  const channelId = env.DISCORD_CHANNEL_ID
  if (!channelId || channelId.trim() === '') {
    throw new Error(
      'DISCORD_CHANNEL_ID is not set. Copy env.example to .env.local and add the ' +
        '#ai-cs-digest channel id (see lib/digest/README.md).',
    )
  }
  const channelName = env.DISCORD_CHANNEL_NAME
  return {
    token,
    channelId,
    channelName:
      channelName === undefined || channelName.trim() === ''
        ? DEFAULT_CHANNEL_NAME
        : channelName.trim(),
    maxChars: positiveInt(
      env.DIGEST_MAX_CHARS,
      DEFAULT_MAX_CHARS,
      DISCORD_CONTENT_LIMIT,
    ),
    lookbackHours: positiveInt(
      env.DIGEST_LOOKBACK_HOURS,
      DEFAULT_LOOKBACK_HOURS,
      24 * 30,
    ),
    maxItems: positiveInt(env.DIGEST_MAX_ITEMS, DEFAULT_MAX_ITEMS, 10_000),
  }
}
