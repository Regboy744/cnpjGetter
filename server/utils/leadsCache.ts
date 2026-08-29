// In-memory cache of search results so paging and re-counting never re-run
// the expensive scan+sort. One entry per unique filter combination (conf
// tier excluded — see baseCacheKey): the first 10k {cnpj, confianca} in
// display order (400 pages) plus the all-tier total. LRU-capped.
// counting: an exact background count is still running (total holds the
// capped value until it lands and flips capped back to false)
export interface SearchEntry {
  cnpjs: { cnpj: string, confianca: string | null }[]
  total: number
  capped: boolean
  counting?: boolean
  at: number
}

const TTL_MS = 10 * 60 * 1000
const MAX_ENTRIES = 30

// survives Nitro HMR reloads in dev
const cache = ((globalThis as unknown as { __leadsCache?: Map<string, SearchEntry> }).__leadsCache ??= new Map())

export function getCachedSearch(key: string): SearchEntry | null {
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

// returns the stored object: callers that update it later (the background
// exact count) must mutate the instance the cache actually holds
export function setCachedSearch(key: string, entry: Omit<SearchEntry, 'at'>): SearchEntry {
  const stored = { ...entry, at: Date.now() }
  cache.set(key, stored)
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
  return stored
}

// called after a base update swaps in a new leads table
export function clearLeadsCache() {
  cache.clear()
}
