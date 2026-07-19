// AI suggestions for a niche query. Two independent modes so the UI can fire
// them in parallel: the embedding rank is near-instant, the LLM keywords take
// a few seconds on CPU.
//   /api/suggest?q=...        -> { cnaes: [{codigo, descricao, score}] }
//   /api/suggest?q=...&kw=1   -> { keywords: [string] }
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const q = String(query.q ?? '').trim()
  if (!q) throw createError({ statusCode: 400, message: 'Informe o que você procura (q).' })

  if (query.kw === '1') {
    return { keywords: await suggestKeywords(q) }
  }
  return { cnaes: await suggestCnaes(getPool(), q) }
})
