import { parseFeed } from '../rss'
import { fetchText, type SourceDef } from '../types'

const FEED_URL = 'https://openai.com/news/rss.xml'

export const openai: SourceDef = {
  slug: 'openai',
  name: 'OpenAI News',
  kind: 'rss',
  url: FEED_URL,
  async fetchItems(fetchFn) {
    return parseFeed(await fetchText(fetchFn, FEED_URL))
  },
}
