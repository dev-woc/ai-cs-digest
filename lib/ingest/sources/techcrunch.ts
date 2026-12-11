import { parseFeed } from '../rss'
import { fetchText, type SourceDef } from '../types'

const FEED_URL = 'https://techcrunch.com/category/artificial-intelligence/feed/'

export const techcrunch: SourceDef = {
  slug: 'techcrunch',
  name: 'TechCrunch AI',
  kind: 'rss',
  url: FEED_URL,
  async fetchItems(fetchFn) {
    return parseFeed(await fetchText(fetchFn, FEED_URL))
  },
}
