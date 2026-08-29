// Poll target for the exact count that /api/leads kicks off in the background
// when a search tops 100k. Cache-only: never touches the leads table.
export default defineEventHandler(async (event) => {
  const f = parseFilters(getQuery(event) as Record<string, unknown>)
  await resolveCity(getPool(), f)
  // must resolve to the exact same key leads.get.ts used for this filter
  // combo — narrowed confiança gets its own background count (see there)
  const { confExpr } = buildLeadsQuery(f)
  const narrowConf = f.conf.length > 0 && f.conf.length < 3 && confExpr !== 'NULL'
  const key = narrowConf ? 'v6:conf:' + JSON.stringify(f) : baseCacheKey(f)
  const hit = getCachedSearch(key)
  if (!hit) return { known: false }
  return { known: true, total: hit.total, capped: hit.capped, counting: !!hit.counting }
})
