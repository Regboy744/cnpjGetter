// In-memory cache of search results (ordered cnpj lists) so that paging and
// re-counting never re-run the expensive scan+sort. One entry per unique
// filter combination, ~1.4 MB worst case (100k cnpjs), LRU-capped.
interface CacheEntry { cnpjs: string[], capped: boolean, at: number }

const TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 30

// survives Nitro HMR reloads in dev
const cache = ((globalThis as unknown as { __leadsCache?: Map<string, CacheEntry> }).__leadsCache ??= new Map())

export function getCachedSearch(key: string): CacheEntry | null {
  const e = cache.get(key)
  if (!e) return null
  if (Date.now() - e.at > TTL_MS) {
    cache.delete(key)
    return null
  }
  // refresh LRU position
  cache.delete(key)
  cache.set(key, e)
  return e
}

export function setCachedSearch(key: string, cnpjs: string[], capped: boolean) {
  cache.set(key, { cnpjs, capped, at: Date.now() })
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

// called after a base update swaps in a new leads table
export function clearLeadsCache() {
  cache.clear()
}
