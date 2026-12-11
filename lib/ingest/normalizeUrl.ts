export function normalizeUrl(u: string): string | null {
  let url: URL
  try {
    url = new URL(u)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  url.protocol = 'https:'
  url.hash = ''
  const kept: Array<[string, string]> = []
  for (const [k, v] of url.searchParams) {
    const key = k.toLowerCase()
    if (key.startsWith('utm_') || key === 'fbclid' || key === 'gclid' || key === 'ref') continue
    kept.push([k, v])
  }
  kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
  url.search = ''
  for (const [k, v] of kept) url.searchParams.append(k, v)
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  }
  return url.toString()
}
