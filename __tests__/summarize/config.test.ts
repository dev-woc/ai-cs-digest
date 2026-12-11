import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_MODEL_ATTEMPTS,
  DEFAULT_SUMMARIZE_LIMIT,
  DEFAULT_SUMMARIZER_BASE_URL,
  DEFAULT_SUMMARIZER_MODELS,
  getSummarizerConfig,
} from '@/lib/summarize/config'

const KEY = 'test-client-key-not-a-real-secret'

describe('getSummarizerConfig', () => {
  it('throws when SUMMARIZER_API_KEY is missing or empty', () => {
    expect(() => getSummarizerConfig({})).toThrow(/SUMMARIZER_API_KEY/)
    expect(() => getSummarizerConfig({ SUMMARIZER_API_KEY: '  ' })).toThrow(
      /SUMMARIZER_API_KEY/,
    )
  })

  it('applies defaults for base url, models, attempts and limit', () => {
    const cfg = getSummarizerConfig({ SUMMARIZER_API_KEY: KEY })
    expect(cfg.baseUrl).toBe(DEFAULT_SUMMARIZER_BASE_URL)
    expect(cfg.models).toEqual(DEFAULT_SUMMARIZER_MODELS)
    expect(cfg.maxModelAttempts).toBe(DEFAULT_MAX_MODEL_ATTEMPTS)
    expect(cfg.limit).toBe(DEFAULT_SUMMARIZE_LIMIT)
  })

  it('parses a comma-separated ordered pool, trimming blanks', () => {
    const cfg = getSummarizerConfig({
      SUMMARIZER_API_KEY: KEY,
      SUMMARIZER_MODELS: ' m1 , m2 ,,m3 ',
    })
    expect(cfg.models).toEqual(['m1', 'm2', 'm3'])
  })

  it('falls back to the default pool when SUMMARIZER_MODELS is empty', () => {
    expect(
      getSummarizerConfig({ SUMMARIZER_API_KEY: KEY, SUMMARIZER_MODELS: ' , ' }).models,
    ).toEqual(DEFAULT_SUMMARIZER_MODELS)
  })

  it('strips trailing slashes from the base url', () => {
    expect(
      getSummarizerConfig({
        SUMMARIZER_API_KEY: KEY,
        SUMMARIZER_BASE_URL: 'http://gateway.test:8317//',
      }).baseUrl,
    ).toBe('http://gateway.test:8317')
  })

  it('ignores non-positive or non-integer attempt/limit values', () => {
    const cfg = getSummarizerConfig({
      SUMMARIZER_API_KEY: KEY,
      SUMMARIZER_MAX_MODEL_ATTEMPTS: '0',
      SUMMARIZE_LIMIT: 'lots',
    })
    expect(cfg.maxModelAttempts).toBe(DEFAULT_MAX_MODEL_ATTEMPTS)
    expect(cfg.limit).toBe(DEFAULT_SUMMARIZE_LIMIT)
  })

  it('reads env at call time, not at import time', () => {
    // Importing the module above ran with no SUMMARIZER_API_KEY set at all;
    // a module-level read would have thrown (or captured undefined) already.
    const env: Record<string, string> = { SUMMARIZER_API_KEY: KEY }
    expect(getSummarizerConfig(env).apiKey).toBe(KEY)
    env.SUMMARIZER_BASE_URL = 'http://second.test:8317'
    expect(getSummarizerConfig(env).baseUrl).toBe('http://second.test:8317')
  })
})
