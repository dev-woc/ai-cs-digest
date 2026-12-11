import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { normalizeUrl } from './normalizeUrl'
import type { IngestedItem } from './types'

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ['item', 'entry', 'link'].includes(name),
})

type Node = unknown

function text(v: Node): string | null {
  if (v == null) return null
  if (typeof v === 'string') return v.trim() || null
  if (typeof v === 'number') return String(v)
  if (Array.isArray(v)) return text(v[0])
  if (typeof v === 'object') return text((v as Record<string, Node>)['#text'])
  return null
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

export function toExcerpt(html: string | null): string | null {
  if (!html) return null
  const plain = decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
  if (!plain) return null
  return plain.length > 500 ? plain.slice(0, 500) : plain
}

function toDate(v: Node): Date | null {
  const s = text(v)
  if (!s) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

function validLink(u: string | null): string | null {
  if (!u) return null
  return normalizeUrl(u) ? u : null
}

function atomHref(links: Node): string | null {
  const arr = (Array.isArray(links) ? links : links == null ? [] : [links]) as Array<
    Record<string, string> | string
  >
  const objs = arr.filter((l): l is Record<string, string> => typeof l === 'object' && l !== null)
  const alt =
    objs.find((l) => l['@_rel'] === 'alternate') ?? objs.find((l) => !l['@_rel']) ?? objs[0]
  return alt?.['@_href']?.trim() || null
}

function asList(v: Node): Node[] {
  return Array.isArray(v) ? v : v == null ? [] : [v]
}

export function parseFeed(xml: string): IngestedItem[] {
  const valid = XMLValidator.validate(xml)
  if (valid !== true) {
    throw new Error(`Unparsable feed XML: ${valid.err.msg}`)
  }
  let doc: Record<string, unknown>
  try {
    doc = parser.parse(xml)
  } catch (e) {
    throw new Error(`Unparsable feed XML: ${(e as Error).message}`)
  }
  const rss = doc?.rss as Record<string, unknown> | undefined
  const channel = rss?.channel as Record<string, unknown> | undefined
  const feed = doc?.feed as Record<string, unknown> | undefined
  const out: IngestedItem[] = []

  if (channel && typeof channel === 'object') {
    const items = (channel.item ?? []) as Array<Record<string, Node>>
    for (const it of items) {
      const title = text(it.title)
      const url = validLink(text(it.link))
      if (!title || !url) continue
      const authors = asList(it['dc:creator'])
        .map(text)
        .filter((a): a is string => !!a)
      out.push({
        externalId: text(it.guid),
        url,
        title,
        excerpt: toExcerpt(text(it.description)),
        authors: authors.length ? authors : null,
        publishedAt: toDate(it.pubDate),
        raw: it,
      })
    }
    return out
  }

  if (feed && typeof feed === 'object') {
    const entries = (feed.entry ?? []) as Array<Record<string, Node>>
    for (const en of entries) {
      const title = text(en.title)
      const url = validLink(atomHref(en.link))
      if (!title || !url) continue
      const author = text((en.author as Record<string, Node> | undefined)?.name)
      out.push({
        externalId: text(en.id),
        url,
        title,
        excerpt: toExcerpt(text(en.summary)),
        authors: author ? [author] : null,
        publishedAt: toDate(en.published) ?? toDate(en.updated),
        raw: en,
      })
    }
    return out
  }

  throw new Error('Feed has no RSS channel or Atom feed root')
}
