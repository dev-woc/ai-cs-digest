import { normalizeUrl } from '@/lib/ingest/normalizeUrl'

/** Max characters of the source excerpt sent to the model. */
export const EXCERPT_LIMIT = 1000
/** Max characters of a stored summary. */
export const MAX_SUMMARY_CHARS = 1200
export const MIN_SENTENCES = 2
export const MAX_SENTENCES = 4

/**
 * The only raw-item fields the model ever sees. Deliberately narrower than the
 * `raw_items` row: no authors, no dates, no `raw` JSON — nothing the model could
 * turn into an invented detail (PRD: "facts only from the supplied title+excerpt").
 */
export interface SummarizeItemInput {
  title: string
  url: string
  excerpt: string | null
}

export const SYSTEM_PROMPT = [
  'You summarize AI and computer-science news items for a small technical audience.',
  'Write 2 to 4 sentences of plain language: what the item is, and why it might matter.',
  'Use only facts stated in the title and excerpt you are given. Never add numbers,',
  'names, dates, benchmarks, or claims that are not in them. If something is unclear,',
  'say less rather than guess. Do not include URLs. Do not use bullet points, headings,',
  'markdown, or a preamble like "This article". Reply with the summary text only.',
].join(' ')

const NO_EXCERPT_NOTE =
  'No excerpt was provided for this item. Summarize from the title alone and do not ' +
  'add details that are not in the title.'

export function buildPrompt(item: SummarizeItemInput): string {
  const excerpt =
    item.excerpt === null || item.excerpt.trim() === ''
      ? NO_EXCERPT_NOTE
      : truncate(item.excerpt.trim(), EXCERPT_LIMIT)
  return [
    `Title: ${item.title}`,
    `URL: ${item.url}`,
    `Excerpt: ${excerpt}`,
    '',
    'Write the 2-4 sentence summary now.',
  ].join('\n')
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max)
}

/**
 * Sentence count for the 2-4 sentence rule: split after runs of terminating
 * punctuation that are followed by whitespace or the end of the string, then
 * count the non-empty segments. Mid-token dots ("1.5x", "a.b" in a URL) are not
 * followed by whitespace, so they never split; an abbreviation whose final dot
 * does end a token ("e.g. ") does count, which is a known and accepted
 * imprecision — see the tests.
 */
export function countSentences(text: string): number {
  return text.split(/[.!?]+(?=\s|$)/).filter((s) => s.trim() !== '').length
}

export interface ValidationResult {
  ok: boolean
  /** Present when `ok` is false. Safe to log: never contains the API key. */
  reason?: string
}

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>()[\]{}"']+/gi

function urlsIn(text: string): string[] {
  return (text.match(URL_RE) ?? []).map((u) =>
    (u.startsWith('www.') ? `https://${u}` : u).replace(/[.,;:]+$/, ''),
  )
}

/**
 * Anti-fabrication guard. Rejects anything that isn't 2-4 sentences, is empty or
 * oversized, or cites a URL other than its own source (a model that invents a
 * link is inventing content).
 */
export function validateSummary(text: string, sourceUrl: string): ValidationResult {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  if (trimmed === '') return { ok: false, reason: 'empty summary' }
  if (trimmed.length > MAX_SUMMARY_CHARS) {
    return { ok: false, reason: `summary longer than ${MAX_SUMMARY_CHARS} chars` }
  }
  const sentences = countSentences(trimmed)
  if (sentences < MIN_SENTENCES || sentences > MAX_SENTENCES) {
    return {
      ok: false,
      reason: `expected ${MIN_SENTENCES}-${MAX_SENTENCES} sentences, got ${sentences}`,
    }
  }
  const allowed = new Set(
    [sourceUrl, normalizeUrl(sourceUrl) ?? sourceUrl].filter(
      (u): u is string => typeof u === 'string' && u !== '',
    ),
  )
  for (const url of urlsIn(trimmed)) {
    const normalized = normalizeUrl(url) ?? url
    if (!allowed.has(url) && !allowed.has(normalized)) {
      return { ok: false, reason: 'summary cites a URL that is not its source' }
    }
  }
  return { ok: true }
}
