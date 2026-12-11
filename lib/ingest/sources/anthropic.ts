import { XMLParser } from 'fast-xml-parser'
import { normalizeUrl } from '../normalizeUrl'
import { toExcerpt } from '../rss'
import {
  fetchText,
  type FetchFn,
  type FetchOptions,
  type IngestedItem,
  type SourceDef,
} from '../types'

const SITEMAP_URL = 'https://www.anthropic.com/sitemap.xml'
const NEWS_RE = /^https:\/\/www\.anthropic\.com\/news\/[^/]+$/
const EXCLUDED = new Set([
  'https://www.anthropic.com/news/announcements',
  'https://www.anthropic.com/news/models',
])
const LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000
const MAX_PER_RUN = 10

const parser = new XMLParser({
  parseTagValue: false,
  isArray: (n) => n === 'url',
})

function decode(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function metaContent(html: string, keys: string[]): string | null {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const attrs: Record<string, string> = {}
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3]
    }
    const key = (attrs.property ?? attrs.name ?? '').toLowerCase()
    if (keys.includes(key) && attrs.content?.trim()) return decode(attrs.content.trim())
  }
  return null
}

function jsonLdDate(html: string): string | null {
  for (const m of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const stack: unknown[] = [JSON.parse(m[1])]
      while (stack.length) {
        const n = stack.pop()
        if (Array.isArray(n)) stack.push(...n)
        else if (n && typeof n === 'object') {
          const o = n as Record<string, unknown>
          if (typeof o.datePublished === 'string') return o.datePublished
          stack.push(...Object.values(o))
        }
      }
    } catch {
      // ignore malformed JSON-LD
    }
  }
  return null
}

export function parseArticle(html: string, url: string): IngestedItem | null {
  let title = metaContent(html, ['og:title'])
  if (!title) {
    const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
    title = t ? decode(t[1].replace(/\s+/g, ' ').trim()) : null
  }
  title = title ? title.replace(/\s*\\\s*Anthropic\s*$/, '').trim() : null
  if (!title) return null
  const desc = metaContent(html, ['og:description', 'description'])
  const pub = metaContent(html, ['article:published_time']) ?? jsonLdDate(html)
  const d = pub ? new Date(pub) : null
  return {
    externalId: null,
    url,
    title,
    excerpt: toExcerpt(desc),
    authors: null,
    publishedAt: d && !Number.isNaN(d.getTime()) ? d : null,
    raw: { url, title, description: desc, published: pub },
  }
}

async function fetchItems(fetchFn: FetchFn, opts: FetchOptions = {}): Promise<IngestedItem[]> {
  const now = opts.now ?? new Date()
  const doc = parser.parse(await fetchText(fetchFn, SITEMAP_URL))
  const urls = (doc?.urlset?.url ?? []) as Array<{ loc?: string; lastmod?: string }>
  const cutoff = now.getTime() - LOOKBACK_MS
  const candidates: Array<{ loc: string; t: number }> = []
  for (const u of urls) {
    const loc = u.loc?.trim()
    if (!loc || !u.lastmod || !NEWS_RE.test(loc) || EXCLUDED.has(loc)) continue
    const t = new Date(u.lastmod).getTime()
    if (Number.isNaN(t) || t < cutoff) continue
    candidates.push({ loc, t })
  }
  candidates.sort((a, b) => b.t - a.t)

  const items: IngestedItem[] = []
  let fetched = 0
  for (const { loc } of candidates) {
    if (fetched >= MAX_PER_RUN) break
    const norm = normalizeUrl(loc)
    if (!norm) continue
    if (opts.isSeen && (await opts.isSeen(norm))) continue
    fetched++
    const item = parseArticle(await fetchText(fetchFn, loc), loc)
    if (item) items.push(item)
  }
  return items
}

export const anthropic: SourceDef = {
  slug: 'anthropic',
  name: 'Anthropic News',
  kind: 'rss',
  url: SITEMAP_URL,
  fetchItems,
}
