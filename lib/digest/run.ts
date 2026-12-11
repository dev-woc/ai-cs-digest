import { getDb } from '@/lib/db'
import {
  digestHeader,
  formatDigest,
  NO_ITEMS_MESSAGE,
  type DigestItem,
} from './format'
import { getDigestConfig, type DigestConfig } from './config'
import {
  getChannel,
  postChannelMessage,
  type DiscordConfig,
  type FetchFn,
} from './post'
import { markPosted, selectDigestItems, type Sql } from './store'

export interface DigestDeps {
  sql?: Sql
  fetchFn?: FetchFn
  env?: Record<string, string | undefined>
  logger?: Pick<Console, 'error' | 'log'>
  now?: () => Date
  /**
   * Format only: no channel lookup, no POST, no `markPosted`. The human review
   * path — lets someone read exactly what would go out before it does.
   */
  dryRun?: boolean
  /** Injected so tests never actually wait out a Discord rate limit. */
  sleep?: (ms: number) => Promise<void>
}

export interface DigestResult {
  ok: boolean
  /** Messages successfully sent to Discord (0 in dry-run, 1 for the fallback). */
  posted: number
  /** The formatted messages — sent, or returned unsent under `dryRun`. */
  messages: string[]
  itemCount: number
  truncatedCount: number
  /** `seen_items` rows this run stamped as posted. */
  markedPosted: number
  /** Safe to log: never contains the bot token. */
  errors: string[]
  startedAt: string
  finishedAt: string
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Builds and posts the daily digest. Library only: **no API route, no cron and
 * no Vercel config here** — pipeline scheduling is WAY-111, deliberately left
 * pending so this module can't contradict that decision.
 *
 * Failure semantics (PRD §7: "a visible failure log, not a silent empty
 * digest"):
 *
 * - Bad config or DB → `ok: false`, nothing posted, and in particular the
 *   "no items" fallback is NOT sent — a failed run must never look like a day
 *   with no news.
 * - Zero selected rows → exactly one `NO_ITEMS_MESSAGE`, nothing marked posted,
 *   and no item text synthesised from anything else.
 * - Non-empty digest → the channel is fetched and its name must match
 *   `DISCORD_CHANNEL_NAME`; a mismatch refuses the whole run (`ok: false`, zero
 *   posts) rather than posting into the wrong channel. The same guard runs
 *   before the fallback message.
 * - Messages go out sequentially, and each one is marked posted immediately
 *   after it succeeds, so a mid-batch failure leaves at most one message
 *   un-marked instead of re-posting the whole digest next time.
 * - Any post failure stops the batch (`ok: false`) and does not fall back.
 *
 * The token is read only through `getDigestConfig`, and appears in no log line,
 * error or returned field.
 */
export async function runDigest(deps: DigestDeps = {}): Promise<DigestResult> {
  const logger = deps.logger ?? console
  const now = deps.now ?? (() => new Date())
  const started = now()
  const dryRun = deps.dryRun === true
  const result: DigestResult = {
    ok: true,
    posted: 0,
    messages: [],
    itemCount: 0,
    truncatedCount: 0,
    markedPosted: 0,
    errors: [],
    startedAt: started.toISOString(),
    finishedAt: '',
  }

  try {
    const cfg = getDigestConfig(deps.env ?? process.env)
    const sql = deps.sql ?? (getDb() as unknown as Sql)

    const runAt = now()
    const since = new Date(runAt.getTime() - cfg.lookbackHours * 3_600_000)
    const rows = await selectDigestItems(sql, { since, limit: cfg.maxItems })

    if (rows.length === 0) {
      // Never synthesise an item: an empty selection is reported as an empty day.
      result.messages = [NO_ITEMS_MESSAGE]
      if (dryRun) return finish(result, now(), logger)
      await assertChannelName(cfg, deps)
      await post(deps, cfg, NO_ITEMS_MESSAGE)
      result.posted = 1
      return finish(result, now(), logger)
    }

    const items: DigestItem[] = rows.map((r) => ({
      id: r.id,
      summary: r.summary,
      sourceTitle: r.sourceTitle,
      sourceUrl: r.sourceUrl,
      createdAt: r.createdAt,
      sourceSlug: r.sourceSlug,
    }))
    const formatted = formatDigest(items, {
      maxChars: cfg.maxChars,
      header: digestHeader(runAt),
    })
    result.messages = formatted.messages
    result.itemCount = formatted.itemCount
    result.truncatedCount = formatted.truncatedCount

    if (dryRun) return finish(result, now(), logger)

    await assertChannelName(cfg, deps)

    for (let i = 0; i < formatted.messages.length; i++) {
      // Deliberately sequential: polite to a shared rate limit, and the logs
      // stay readable in the order the messages appear in the channel.
      await post(deps, cfg, formatted.messages[i])
      result.posted++
      // Mark only what this message actually carried, immediately. A failure
      // part-way through therefore leaves at most one message un-marked, rather
      // than the whole digest being re-posted next run.
      const urls = formatted.messageUrls[i] ?? []
      if (urls.length > 0) {
        const { marked } = await markPosted(sql, urls, now())
        result.markedPosted += marked
      }
    }
    if (result.posted > 0)
      logger.log(`[digest] posted ${result.posted} message(s)`)
  } catch (err) {
    logger.error('[digest] run failed', err)
    result.ok = false
    result.errors.push(msg(err))
  }

  return finish(result, now(), logger)
}

function finish(
  result: DigestResult,
  at: Date,
  logger: Pick<Console, 'error' | 'log'>,
): DigestResult {
  result.finishedAt = at.toISOString()
  logger.log(
    `[digest] ok=${result.ok} items=${result.itemCount} ` +
      `messages=${result.messages.length} posted=${result.posted} ` +
      `errors=${result.errors.length}`,
  )
  return result
}

/**
 * Mechanical "only #ai-cs-digest" guarantee: the configured channel id is
 * resolved, and the run refuses unless its name is exactly the configured one.
 * A wrong or stale id fails closed instead of posting into someone else's
 * channel.
 */
async function assertChannelName(
  cfg: DigestConfig,
  deps: DigestDeps,
): Promise<void> {
  const channel = await getChannel(
    { token: cfg.token, channelId: cfg.channelId },
    { fetchFn: deps.fetchFn, maxAttempts: 2, sleep: deps.sleep },
  )
  if (channel.name !== cfg.channelName) {
    throw new Error(
      `refusing to post: channel ${cfg.channelId} is named ` +
        `${JSON.stringify(channel.name)}, expected ${JSON.stringify(cfg.channelName)}`,
    )
  }
}

async function post(
  deps: DigestDeps,
  cfg: DigestConfig,
  content: string,
): Promise<void> {
  const discord: DiscordConfig = { token: cfg.token, channelId: cfg.channelId }
  await postChannelMessage(discord, content, {
    fetchFn: deps.fetchFn,
    sleep: deps.sleep,
  })
}
