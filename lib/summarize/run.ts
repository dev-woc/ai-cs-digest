import { getDb } from '@/lib/db'
import { callModel, type FetchFn } from './client'
import { getSummarizerConfig, type SummarizerConfig } from './config'
import { buildPrompt, SYSTEM_PROMPT, validateSummary } from './prompt'
import { insertSummary, selectUnsummarized, type Sql, type UnsummarizedItem } from './store'

export interface SummarizeDeps {
  sql?: Sql
  fetchFn?: FetchFn
  env?: Record<string, string | undefined>
  /** Overrides `SUMMARIZER_MODELS`. */
  models?: string[]
  /** Overrides `SUMMARIZE_LIMIT`. */
  limit?: number
  /** Overrides `SUMMARIZER_MAX_MODEL_ATTEMPTS`. */
  maxModelAttempts?: number
  logger?: Pick<Console, 'error' | 'log'>
  now?: () => Date
}

export interface SummarizeItemResult {
  id: number
  sourceSlug: string
  status: 'summarized' | 'skipped' | 'failed'
  /** The pool model id that produced the stored summary. */
  model?: string
  /** Reason the item could not be summarized. Safe to log: no secrets. */
  error?: string
}

export interface SummarizeResult {
  ok: boolean
  considered: number
  summarized: number
  skipped: number
  failed: number
  errors: string[]
  items: SummarizeItemResult[]
  startedAt: string
  finishedAt: string
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Summarizes every unsummarized raw item, up to `limit` per run.
 *
 * Failure semantics: each item is isolated. A model call that errors, or a
 * response that fails validation, moves on to the next model in the pool; if
 * every attempt fails the item is logged and skipped, and the run continues.
 * Such items still have no `summaries` row, so they are picked up again by the
 * next run by design — that is the retry path, bounded by `SUMMARIZE_LIMIT` so a
 * permanently-bad item can never block the batch.
 *
 * Items are processed sequentially (not `Promise.allSettled`) to keep the load
 * on the shared house gateway polite and the logs readable.
 */
export async function runSummarize(
  deps: SummarizeDeps = {},
): Promise<SummarizeResult> {
  const logger = deps.logger ?? console
  const now = deps.now ?? (() => new Date())
  const started = now()
  const result: SummarizeResult = {
    ok: true,
    considered: 0,
    summarized: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    items: [],
    startedAt: started.toISOString(),
    finishedAt: '',
  }

  try {
    const cfg = getSummarizerConfig(deps.env ?? process.env)
    const sql = deps.sql ?? (getDb() as unknown as Sql)
    const models = deps.models ?? cfg.models
    const limit = deps.limit ?? cfg.limit
    // Never spend more calls on one item than there are models to try.
    const maxAttempts = Math.min(
      deps.maxModelAttempts ?? cfg.maxModelAttempts,
      models.length,
    )

    const items = await selectUnsummarized(sql, models, limit)
    result.considered = items.length

    for (const item of items) {
      const r = await summarizeItem(sql, item, cfg, models, maxAttempts, deps, logger)
      result.items.push(r)
      if (r.status === 'summarized') result.summarized++
      else if (r.status === 'skipped') result.skipped++
      else result.failed++
      if (r.error && r.status === 'failed') result.errors.push(`${r.id}: ${r.error}`)
    }
  } catch (err) {
    logger.error('[summarize] run failed', err)
    result.ok = false
    result.errors.push(msg(err))
  }

  result.finishedAt = now().toISOString()
  logger.log(
    `[summarize] ok=${result.ok} considered=${result.considered} ` +
      `summarized=${result.summarized} skipped=${result.skipped} ` +
      `failed=${result.failed} errors=${result.errors.length}`,
  )
  return result
}

async function summarizeItem(
  sql: Sql,
  item: UnsummarizedItem,
  cfg: SummarizerConfig,
  models: string[],
  maxAttempts: number,
  deps: SummarizeDeps,
  logger: Pick<Console, 'error' | 'log'>,
): Promise<SummarizeItemResult> {
  const base = { id: item.id, sourceSlug: item.source_slug }
  // Only title/url/excerpt ever reach the model.
  const prompt = buildPrompt({ title: item.title, url: item.url, excerpt: item.excerpt })
  let lastError = 'no model available'

  for (let i = 0; i < maxAttempts; i++) {
    const model = models[i]
    try {
      const text = await callModel(
        { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey },
        model,
        prompt,
        { system: SYSTEM_PROMPT, fetchFn: deps.fetchFn },
      )
      const verdict = validateSummary(text, item.url)
      if (!verdict.ok) {
        lastError = `${model}: ${verdict.reason}`
        logger.error(`[summarize] rejected ${model} output for item ${item.id}: ${verdict.reason}`)
        continue
      }
      const { inserted } = await insertSummary(sql, {
        rawItemId: item.id,
        summary: text.trim(),
        // The requested pool id, not the response's `model` field, so the
        // (raw_item_id, model) unique constraint stays deterministic.
        model,
        // Provenance comes from the DB row, never from the model.
        sourceTitle: item.title,
        sourceUrl: item.url,
      })
      return inserted
        ? { ...base, status: 'summarized', model }
        : { ...base, status: 'skipped', model, error: 'already summarized' }
    } catch (err) {
      lastError = `${model}: ${msg(err)}`
      logger.error(`[summarize] model ${model} failed for item ${item.id}: ${msg(err)}`)
    }
  }

  logger.error(`[summarize] item ${item.id} not summarized: ${lastError}`)
  return { ...base, status: 'failed', error: lastError }
}
