import { parseFeed } from '../rss'
import { fetchText, type SourceDef } from '../types'

const FEED_URL = 'https://deepmind.google/blog/rss.xml'

export const deepmind: SourceDef = {
  slug: 'deepmind',
  name: 'Google DeepMind News',
  kind: 'rss',
  url: FEED_URL,
  async fetchItems(fetchFn) {
    return parseFeed(await fetchText(fetchFn, FEED_URL))
  },
}
