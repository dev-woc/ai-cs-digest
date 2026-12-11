import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CHANNEL_NAME,
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_ITEMS,
  DISCORD_CONTENT_LIMIT,
  getDigestConfig,
} from '@/lib/digest/config'

const TOKEN = 'test-bot-token-not-a-real-secret'
const CHANNEL = '123456789012345678'
const MINIMAL = { DISCORD_BOT_TOKEN: TOKEN, DISCORD_CHANNEL_ID: CHANNEL }

describe('getDigestConfig', () => {
  it('throws when DISCORD_BOT_TOKEN is missing, empty or blank', () => {
    expect(() =>
      getDigestConfig({ DISCORD_CHANNEL_ID: CHANNEL }),
    ).toThrow(/DISCORD_BOT_TOKEN/)
    expect(() =>
      getDigestConfig({ ...MINIMAL, DISCORD_BOT_TOKEN: '' }),
    ).toThrow(/DISCORD_BOT_TOKEN/)
    expect(() =>
      getDigestConfig({ ...MINIMAL, DISCORD_BOT_TOKEN: '   ' }),
    ).toThrow(/DISCORD_BOT_TOKEN/)
  })

  it('throws when DISCORD_CHANNEL_ID is missing, empty or blank', () => {
    expect(() => getDigestConfig({ DISCORD_BOT_TOKEN: TOKEN })).toThrow(
      /DISCORD_CHANNEL_ID/,
    )
    expect(() => getDigestConfig({ ...MINIMAL, DISCORD_CHANNEL_ID: '' })).toThrow(
      /DISCORD_CHANNEL_ID/,
    )
    expect(() => getDigestConfig({ ...MINIMAL, DISCORD_CHANNEL_ID: '  ' })).toThrow(
      /DISCORD_CHANNEL_ID/,
    )
  })

  it('never puts the token in the error it throws', () => {
    let message = ''
    try {
      getDigestConfig({ DISCORD_CHANNEL_ID: CHANNEL })
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).toMatch(/DISCORD_BOT_TOKEN/)
    expect(message).not.toContain(TOKEN)
  })

  it('applies the documented defaults', () => {
    const cfg = getDigestConfig(MINIMAL)
    expect(cfg.channelName).toBe(DEFAULT_CHANNEL_NAME)
    expect(cfg.channelName).toBe('ai-cs-digest')
    expect(cfg.maxChars).toBe(DEFAULT_MAX_CHARS)
    expect(cfg.maxChars).toBe(1900)
    expect(cfg.lookbackHours).toBe(DEFAULT_LOOKBACK_HOURS)
    expect(cfg.lookbackHours).toBe(24)
    expect(cfg.maxItems).toBe(DEFAULT_MAX_ITEMS)
    expect(cfg.maxItems).toBe(100)
    expect(cfg.token).toBe(TOKEN)
    expect(cfg.channelId).toBe(CHANNEL)
  })

  it('falls back to the default channel name for a blank override', () => {
    expect(
      getDigestConfig({ ...MINIMAL, DISCORD_CHANNEL_NAME: '   ' }).channelName,
    ).toBe(DEFAULT_CHANNEL_NAME)
  })

  it('honours an explicit channel name', () => {
    expect(
      getDigestConfig({ ...MINIMAL, DISCORD_CHANNEL_NAME: 'other-channel' })
        .channelName,
    ).toBe('other-channel')
  })

  it('parses integer overrides', () => {
    const cfg = getDigestConfig({
      ...MINIMAL,
      DIGEST_MAX_CHARS: '1500',
      DIGEST_LOOKBACK_HOURS: '48',
      DIGEST_MAX_ITEMS: '25',
    })
    expect(cfg.maxChars).toBe(1500)
    expect(cfg.lookbackHours).toBe(48)
    expect(cfg.maxItems).toBe(25)
  })

  it('clamps DIGEST_MAX_CHARS to the Discord content cap', () => {
    // Above the cap falls back to the default rather than being accepted.
    expect(
      getDigestConfig({ ...MINIMAL, DIGEST_MAX_CHARS: '2001' }).maxChars,
    ).toBe(DEFAULT_MAX_CHARS)
    // At the cap is allowed, and never exceeds it.
    expect(
      getDigestConfig({ ...MINIMAL, DIGEST_MAX_CHARS: '2000' }).maxChars,
    ).toBe(DISCORD_CONTENT_LIMIT)
  })

  it('ignores non-positive, non-numeric and blank numeric overrides', () => {
    const cfg = getDigestConfig({
      ...MINIMAL,
      DIGEST_MAX_CHARS: 'lots',
      DIGEST_LOOKBACK_HOURS: '0',
      DIGEST_MAX_ITEMS: '-5',
    })
    expect(cfg.maxChars).toBe(DEFAULT_MAX_CHARS)
    expect(cfg.lookbackHours).toBe(DEFAULT_LOOKBACK_HOURS)
    expect(cfg.maxItems).toBe(DEFAULT_MAX_ITEMS)
  })

  it('reads env at call time, not at import time', () => {
    // Importing this module ran with no DISCORD_BOT_TOKEN set at all; a
    // module-level read would have thrown (or captured undefined) already.
    const env: Record<string, string> = { ...MINIMAL }
    expect(getDigestConfig(env).channelId).toBe(CHANNEL)
    env.DISCORD_CHANNEL_ID = '999'
    expect(getDigestConfig(env).channelId).toBe('999')
  })
})
