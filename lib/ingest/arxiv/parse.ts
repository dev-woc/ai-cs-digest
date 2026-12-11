import { XMLParser } from 'fast-xml-parser'

// Source: https://info.arxiv.org/help/api/user-manual.html (Atom response format)

export interface ArxivEntry {
  arxivId: string
  version: number | null
  title: string
  summary: string
  authors: string[]
  published: string | null
  updated: string | null
  primaryCategory: string | null
  categories: string[]
  absUrl: string | null
  pdfUrl: string | null
  comment?: string
  doi?: string
}

export interface ParsedFeed {
  totalResults: number
  entries: ArxivEntry[]
  skippedInvalid: number
}

export class ArxivApiError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ArxivApiError'
  }
}

type Node = Record<string, unknown>

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  isArray: (name) => ['entry', 'author', 'link', 'category'].includes(name),
})

function text(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'object') {
    const t = (v as Node)['#text']
    return t == null ? '' : String(t)
  }
  return String(v)
}

function clean(v: unknown): string {
  return text(v).replace(/\s+/g, ' ').trim()
}

function toIso(v: unknown): string | null {
  const s = clean(v)
  if (!s) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export function parseArxivId(
  idUrl: string,
): { id: string; version: number | null } | null {
  const m = idUrl.trim().match(/^https?:\/\/arxiv\.org\/abs\/(.+?)(?:v(\d+))?$/)
  if (!m || !m[1]) return null
  return { id: m[1], version: m[2] ? Number(m[2]) : null }
}

export function parseArxivFeed(xml: string): ParsedFeed {
  const doc = parser.parse(xml) as Node
  const feed = (doc.feed ?? {}) as Node
  const rawEntries = (feed.entry ?? []) as Node[]

  if (rawEntries.length === 1) {
    const e = rawEntries[0]
    if (clean(e.title) === 'Error' || text(e.id).includes('/api/errors')) {
      throw new ArxivApiError(clean(e.summary) || 'arXiv API returned an error feed')
    }
  }

  const total = Number(text(feed['opensearch:totalResults']))
  const entries: ArxivEntry[] = []
  let skippedInvalid = 0

  for (const e of rawEntries) {
    const parsedId = parseArxivId(text(e.id))
    const title = clean(e.title)
    if (!parsedId || !title) {
      skippedInvalid++
      continue
    }
    const links = (e.link ?? []) as Node[]
    const alt = links.find((l) => l['@_rel'] === 'alternate')
    const pdf = links.find((l) => l['@_title'] === 'pdf')
    const authors = ((e.author ?? []) as Node[])
      .map((a) => clean(a.name))
      .filter(Boolean)
    const categories = ((e.category ?? []) as Node[])
      .map((c) => String(c['@_term'] ?? ''))
      .filter(Boolean)
    const primary = e['arxiv:primary_category'] as Node | undefined
    const entry: ArxivEntry = {
      arxivId: parsedId.id,
      version: parsedId.version,
      title,
      summary: clean(e.summary),
      authors,
      published: toIso(e.published),
      updated: toIso(e.updated),
      primaryCategory: primary?.['@_term'] ? String(primary['@_term']) : null,
      categories,
      absUrl: alt?.['@_href'] ? String(alt['@_href']) : null,
      pdfUrl: pdf?.['@_href'] ? String(pdf['@_href']) : null,
    }
    const comment = clean(e['arxiv:comment'])
    if (comment) entry.comment = comment
    const doi = clean(e['arxiv:doi'])
    if (doi) entry.doi = doi
    entries.push(entry)
  }

  return {
    totalResults: Number.isFinite(total) ? total : entries.length,
    entries,
    skippedInvalid,
  }
}
