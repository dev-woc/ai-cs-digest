/**
 * Summarizer configuration, read from the environment.
 *
 * Like `getDatabaseUrl` in `lib/db.ts`, env vars are read *at call time* — never
 * at module scope — so `next build` in CI succeeds with no env vars set.
 */

/** Default gateway base URL (CliProxyAPI listens on 8317 by default). */
export const DEFAULT_SUMMARIZER_BASE_URL = 'http://127.0.0.1:8317'

/**
 * Default model pool, cheapest first (PRD §5: keep per-run cost near zero by
 * reusing the house CliProxyAPI model pool). An empty `SUMMARIZER_MODELS` falls
 * back to this list.
 */
export const DEFAULT_SUMMARIZER_MODELS = [
  'qwen2.5:3b-instruct',
  'qwen2.5:14b-instruct-q4_K_M',
]

export const DEFAULT_MAX_MODEL_ATTEMPTS = 2
export const DEFAULT_SUMMARIZE_LIMIT = 50

export interface SummarizerConfig {
  /** Gateway base URL, no trailing slash, e.g. `http://127.0.0.1:8317`. */
  baseUrl: string
  /** Client key for the gateway. Deployment secret; never logged. */
  apiKey: string
  /** Ordered model pool; earlier entries are tried first. */
  models: string[]
  /** Upper bound on model calls per raw item. */
  maxModelAttempts: number
  /** Upper bound on raw items considered per run. */
  limit: number
}

function parseModels(raw: string | undefined): string[] {
  if (raw === undefined) return [...DEFAULT_SUMMARIZER_MODELS]
  const models = raw
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m !== '')
  return models.length > 0 ? models : [...DEFAULT_SUMMARIZER_MODELS]
}

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) return fallback
  return n
}

export function getSummarizerConfig(
  env: Record<string, string | undefined> = process.env,
): SummarizerConfig {
  const apiKey = env.SUMMARIZER_API_KEY
  if (!apiKey || apiKey.trim() === '') {
    throw new Error(
      'SUMMARIZER_API_KEY is not set. Copy env.example to .env.local and add ' +
        'your CliProxyAPI client key (see lib/summarize/README.md).',
    )
  }
  const baseUrl = (env.SUMMARIZER_BASE_URL ?? DEFAULT_SUMMARIZER_BASE_URL).replace(
    /\/+$/,
    '',
  )
  return {
    baseUrl,
    apiKey,
    models: parseModels(env.SUMMARIZER_MODELS),
    maxModelAttempts: positiveInt(
      env.SUMMARIZER_MAX_MODEL_ATTEMPTS,
      DEFAULT_MAX_MODEL_ATTEMPTS,
    ),
    limit: positiveInt(env.SUMMARIZE_LIMIT, DEFAULT_SUMMARIZE_LIMIT),
  }
}
