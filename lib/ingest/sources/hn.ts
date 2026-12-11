import { fetchText, type IngestedItem, type SourceDef } from '../types'

const API_URL = 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=100'

export const AI_KEYWORDS =
  /\b(AI|LLMs?|GPT(-?\d+\w*)?|ChatGPT|Claude|Gemini|OpenAI|Anthropic|DeepMind|machine learning|neural|transformers?|diffusion|agents?|agentic)\b/i

interface Hit {
  objectID: string
  title?: string | null
  url?: string | null
  author?: string | null
  created_at_i?: number | null
}

export const hn: SourceDef = {
  slug: 'hn',
  name: 'Hacker News',
  kind: 'hn',
  url: API_URL,
  async fetchItems(fetchFn) {
    const body = JSON.parse(await fetchText(fetchFn, API_URL)) as { hits?: Hit[] }
    if (!Array.isArray(body.hits)) throw new Error('Unexpected HN Algolia response')
    const items: IngestedItem[] = []
    for (const hit of body.hits) {
      if (!hit.title || !hit.objectID || !AI_KEYWORDS.test(hit.title)) continue
      items.push({
        externalId: hit.objectID,
        url: hit.url || `https://news.ycombinator.com/item?id=${hit.objectID}`,
        title: hit.title,
        excerpt: null,
        authors: hit.author ? [hit.author] : null,
        publishedAt:
          typeof hit.created_at_i === 'number' ? new Date(hit.created_at_i * 1000) : null,
        raw: hit,
      })
    }
    return items
  },
}
