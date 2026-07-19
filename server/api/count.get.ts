// Poll target for the exact count that /api/leads kicks off in the background
// when a search tops 100k. Cache-only: never touches the leads table.
export default defineEventHandler(async (event) => {
  const f = parseFilters(getQuery(event) as Record<string, unknown>)
  await resolveCity(getPool(), f)
  const hit = getCachedSearch('v4:' + JSON.stringify(f))
  if (!hit) return { known: false }
  return { known: true, total: hit.total, capped: hit.capped, counting: !!hit.counting }
})
