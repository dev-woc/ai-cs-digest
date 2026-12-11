/**
 * Digest grouping, formatting and message splitting. Pure — no I/O, no DB, no
 * env — so every rule below is directly unit-testable.
 *
 * Formatting is deliberately plain-text-degradable: `**Label**` lines and bare
 * URLs. The Discord docs enumerate only mentions/emoji/timestamps under
 * "Message Formatting" (https://docs.discord.com/developers/reference), so `#`
 * headings and the `<https://url>` embed-suppression wrapper are *not* relied
 * on — every line here still reads correctly if no markdown rendered at all.
 *
 * No text is ever invented, reworded or back-filled: an emitted line is either
 * copied from a `summaries` row or is a truncation of one.
 */

/** Discord's hard cap on `content` — "Message contents (up to 2000 characters)".
 *  https://docs.discord.com/developers/resources/message */
export const DISCORD_CONTENT_LIMIT = 2000

/**
 * Default per-message budget. Deliberately below the hard cap: Discord does not
 * document *how* it counts the 2000 (code points vs UTF-16 code units vs
 * grapheme clusters), so the formatter counts `String.length` (UTF-16 code
 * units, which is >= the code-point count for any astral character) and leaves
 * headroom on top of that.
 */
export const DEFAULT_MAX_CHARS = 1900

/**
 * Characters reserved in every message for the lines added after packing (the
 * date header and the `part i/N` label). The real reserve is computed from the
 * actual header plus a worst-case part label, capped at this; it exists as a
 * documented constant so the reservation is explicit rather than incidental.
 */
export const HEADER_RESERVE = 80

/** Worst-case `… (part i/N)` label length for any realistic message count. */
const PART_LABEL_RESERVE = 18

/** Max characters of a stored summary (`MAX_SUMMARY_CHARS` in lib/summarize). */
export const MAX_SUMMARY_CHARS = 1200

/** Longest item title emitted; longer ones are truncated with a trailing `…`. */
export const MAX_TITLE_CHARS = 200

/** Posted verbatim when a run selects no items. No counts, no filler. */
export const NO_ITEMS_MESSAGE = 'No new AI/CS items were found today.'

export interface DigestGroup {
  key: string
  label: string
  slugs: string[]
}

/**
 * Fixed display order. Any slug outside these four gets its own group, labelled
 * with the slug itself, appended after these in alphabetical order — never
 * dropped, and never relabelled into a group it isn't in.
 */
export const GROUPS: DigestGroup[] = [
  { key: 'arxiv', label: 'arXiv', slugs: ['arxiv'] },
  { key: 'hn', label: 'Hacker News', slugs: ['hn'] },
  { key: 'blogs', label: 'Blogs', slugs: ['openai', 'anthropic', 'deepmind'] },
  { key: 'techcrunch', label: 'TechCrunch', slugs: ['techcrunch'] },
]

export interface DigestItem {
  /** `summaries.id`. */
  id: number
  /** `summaries.summary`. */
  summary: string
  /** `summaries.source_title` — ground truth, copied at insert time. */
  sourceTitle: string
  /** `summaries.source_url` — ground truth, copied at insert time. */
  sourceUrl: string
  /** `summaries.created_at`; earliest wins when a URL appears twice. */
  createdAt: Date
  /** `sources.slug` of the underlying raw item. */
  sourceSlug: string
}

export interface FormattedDigest {
  messages: string[]
  /** Distinct `source_url`s covered, in emit order. */
  urls: string[]
  itemCount: number
  truncatedCount: number
  /** Parallel to `messages`: the item URLs contained in each message. */
  messageUrls: string[][]
}

export interface FormatOptions {
  /** Per-message character budget; clamped to `1..DISCORD_CONTENT_LIMIT`. */
  maxChars?: number
  /** Optional heading line placed at the top of the first message. */
  header?: string
}

/** One de-duplicated item plus whether its title was truncated. */
export interface DedupedEntry {
  item: DigestItem
  truncated: boolean
}

type Entry = DedupedEntry

export function formatDigest(
  items: DigestItem[],
  opts: FormatOptions = {},
): FormattedDigest {
  const maxChars = clamp(
    Number.isFinite(opts.maxChars)
      ? Math.floor(opts.maxChars as number)
      : DEFAULT_MAX_CHARS,
    1,
    DISCORD_CONTENT_LIMIT,
  )
  const entries = dedupeByUrl(items)
  const header = opts.header ?? ''
  // Every message reserves room for the header plus a worst-case part label, so
  // the pass that adds them cannot push a message over budget. Reserving before
  // packing (rather than trimming after) means it is impossible for the *last*
  // part's overflow to swallow content, which trimming at the end could do.
  const reserve = Math.min(
    (header === '' ? 0 : header.length + 1) + PART_LABEL_RESERVE,
    HEADER_RESERVE,
  )

  const blocks = buildBlocks(entries)
  const packed = packBlocks(blocks, maxChars - reserve)
  const messages = withPartNumbers(packed, maxChars, header)

  // Fail closed: throwing before any post beats letting Discord 400 mid-batch.
  for (const m of messages) {
    if (m.length > DISCORD_CONTENT_LIMIT) {
      throw new Error(
        `digest message of ${m.length} chars exceeds the Discord ${DISCORD_CONTENT_LIMIT}-char limit`,
      )
    }
    if (m.length > maxChars) {
      throw new Error(
        `digest message of ${m.length} chars exceeds its ${maxChars}-char budget`,
      )
    }
  }

  return {
    messages,
    urls: entries.map((e) => e.item.sourceUrl),
    itemCount: entries.length,
    truncatedCount: entries.filter((e) => e.truncated).length,
    messageUrls: packed.map((m) => m.urls),
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max)
}

/**
 * Collapses rows that share a `source_url`. `summaries` is
 * `UNIQUE (raw_item_id, model)`, so one story can appear once per pool model;
 * the earliest `created_at` wins (ties broken by the lowest `summaries.id`).
 * Rows with a blank URL are dropped — a digest entry without a link is not one.
 */
export function dedupeByUrl(items: DigestItem[]): Entry[] {
  const byUrl = new Map<string, DigestItem>()
  for (const item of items) {
    const url = item.sourceUrl.trim()
    if (url === '') continue
    const kept = byUrl.get(url)
    if (kept === undefined || earlier(item, kept)) {
      byUrl.set(url, { ...item, sourceUrl: url })
    }
  }
  return [...byUrl.values()].map((item) => ({
    item,
    truncated: Array.from(item.sourceTitle.trim()).length > MAX_TITLE_CHARS,
  }))
}

function earlier(a: DigestItem, b: DigestItem): boolean {
  const at = a.createdAt.getTime()
  const bt = b.createdAt.getTime()
  return at !== bt ? at < bt : a.id < b.id
}

interface GroupEntries {
  heading: string
  entries: Entry[]
}

/**
 * Sorts entries into the four fixed groups (display order above), then one
 * group per unknown slug, labelled with that slug, alphabetical.
 */
function orderByGroup(entries: Entry[]): GroupEntries[] {
  const known = new Map<string, string>()
  for (const g of GROUPS) for (const slug of g.slugs) known.set(slug, g.key)

  const buckets = new Map<string, GroupEntries>()
  for (const g of GROUPS) buckets.set(g.key, { heading: g.label, entries: [] })

  for (const entry of entries) {
    const slug = entry.item.sourceSlug.trim()
    const key = known.get(slug) ?? `other:${slug}`
    let bucket = buckets.get(key)
    if (bucket === undefined) {
      // Not in any of the four groups: its own group, labelled with the slug.
      bucket = { heading: slug, entries: [] }
      buckets.set(key, bucket)
    }
    bucket.entries.push(entry)
  }

  const extra = [...buckets.keys()]
    .filter((k) => k.startsWith('other:'))
    .sort()
    .map((k) => buckets.get(k) as GroupEntries)

  return [
    ...GROUPS.map((g) => buckets.get(g.key) as GroupEntries),
    ...extra,
  ].filter((b) => b.entries.length > 0)
}

/**
 * Renders entries into blocks of exactly three lines — title, URL, summary —
 * the first block of each group carrying that group's heading. A heading is
 * therefore emitted only for groups that actually appear, and only once.
 */
function buildBlocks(entries: Entry[]): Block[] {
  const blocks: Block[] = []
  for (const group of orderByGroup(entries)) {
    group.entries.forEach((entry, i) => {
      blocks.push({
        heading: i === 0 ? `**${group.heading}**` : null,
        lines: itemLines(entry.item),
        url: entry.item.sourceUrl,
      })
    })
  }
  return blocks
}

function itemLines(item: DigestItem): string[] {
  return [
    truncateTitle(item.sourceTitle, MAX_TITLE_CHARS),
    item.sourceUrl.trim(),
    item.summary.trim(),
  ]
}

/**
 * Truncation only — cut at `max` *code points* (so an astral character is never
 * sliced in half) and marked with a trailing `…`.
 */
function truncateTitle(title: string, max: number): string {
  const t = title.trim()
  const chars = Array.from(t)
  return chars.length <= max ? t : `${chars.slice(0, max).join('')}…`
}

interface Block {
  heading: string | null
  lines: string[]
  url: string
}

interface PackedMessage {
  text: string
  urls: string[]
}

interface MessageAcc {
  lines: string[]
  urls: string[]
}

/**
 * `budget` has already been reduced by the header/part-label reserve, so the
 * lines added later can never overflow.
 *
 * A block too big for one message is emitted across several; its URL is
 * attributed to the message carrying its **final** piece, so an item is only
 * ever marked posted once all of its text has actually gone out.
 */
function packBlocks(blocks: Block[], budget: number): PackedMessage[] {
  const out: PackedMessage[] = []
  let acc: MessageAcc | null = null

  for (const block of blocks) {
    const pieces = splitBlock(block, budget)
    pieces.forEach((piece, index) => {
      const last = index === pieces.length - 1
      if (
        acc !== null &&
        render([...acc.lines, '', ...piece]).length > budget
      ) {
        out.push(finish(acc))
        acc = null
      }
      if (acc === null) acc = { lines: [], urls: [] }
      if (acc.lines.length > 0) acc.lines.push('')
      acc.lines.push(...piece)
      if (last) acc.urls.push(block.url)
    })
  }
  if (acc !== null) out.push(finish(acc))
  return out
}

function finish(acc: MessageAcc): PackedMessage {
  return { text: render(acc.lines), urls: [...new Set(acc.urls)] }
}

/** The message text for a set of lines. */
function render(lines: string[]): string {
  return lines.join('\n').trimEnd()
}

/**
 * Splits one item block so every piece fits `budget`. A block that already fits
 * is returned whole; an oversized one has its lines packed in order, cutting
 * individual lines only when a line alone cannot fit (at a whitespace boundary,
 * or a hard cut for content with no whitespace at all, e.g. a very long URL).
 */
function splitBlock(block: Block, budget: number): string[][] {
  const lines = [
    ...(block.heading === null ? [] : [block.heading]),
    ...block.lines,
  ]
  if (render(lines).length <= budget) return [lines]
  return splitLines(lines, budget)
}

function splitLines(lines: string[], budget: number): string[][] {
  const out: string[][] = []
  let rest = lines
  while (rest.length > 0) {
    if (render(rest).length <= budget) {
      out.push(rest)
      break
    }
    if (render([rest[0]]).length > budget) {
      // A single line longer than a whole message: cut it at a whitespace
      // boundary. The space itself stays on the head so the concatenation of
      // all pieces reproduces the original line exactly.
      const [head, tail] = cutText(rest[0], Math.max(budget, 1))
      out.push([head])
      rest = tail === '' ? rest.slice(1) : [tail, ...rest.slice(1)]
      continue
    }
    let k = 1
    while (k < rest.length && render(rest.slice(0, k + 1)).length <= budget) k++
    out.push(rest.slice(0, k))
    rest = rest.slice(k)
  }
  return out
}

/**
 * Splits `text` so that `head + tail === text` exactly — the separating space
 * stays at the *start* of the tail, because a message-level trailing-trim would
 * otherwise drop it. Used only for a single line too long for a whole message
 * (a very long URL, say), where the cut is a plain hard slice.
 */
function cutText(text: string, room: number): [string, string] {
  if (text.length <= room) return [text, '']
  const head = text.slice(0, room)
  const sp = head.lastIndexOf(' ')
  let cut = sp > 0 ? sp : head.length
  // Never leave a high surrogate stranded at the end of a piece: moving it (and
  // with it the pair it starts) into the next one keeps every astral character
  // whole. A lone surrogate would render as U+FFFD. `cut > 1` keeps the head
  // non-empty, so progress is always made.
  if (cut > 1 && /[\uD800-\uDBFF]$/.test(text.slice(0, cut))) cut -= 1
  return [text.slice(0, cut), text.slice(cut)]
}

/**
 * Second pass: prepends the header and `… (part i/N)` when the digest needs
 * more than one message.
 *
 * Packing reserved room for both, so this never overflows in practice. If it
 * somehow would (an absurd message count, or a header longer than
 * `HEADER_RESERVE`), it throws rather than silently trimming content off the
 * end of the digest — the caller then posts nothing at all.
 */
function withPartNumbers(
  packed: PackedMessage[],
  maxChars: number,
  header: string,
): string[] {
  const total = packed.length
  return packed.map((m, i) => {
    const prefix: string[] = []
    if (header !== '') prefix.push(header)
    if (total > 1) prefix.push(`… (part ${i + 1}/${total})`)
    const pre = prefix.length === 0 ? '' : `${prefix.join('\n')}\n`
    const text = `${pre}${m.text}`
    if (text.length > maxChars) {
      throw new Error(
        `digest part ${i + 1}/${total} of ${text.length} chars exceeds its ` +
          `${maxChars}-char budget after numbering`,
      )
    }
    return text.trimEnd()
  })
}

/** The heading the digest opens with, e.g. `**AI/CS digest — 2026-12-11**`. */
export function digestHeader(date: Date): string {
  return `**AI/CS digest — ${date.toISOString().slice(0, 10)}**`
}
