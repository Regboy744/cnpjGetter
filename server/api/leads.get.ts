export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const f = parseFilters(query as Record<string, unknown>)
  const page = Math.max(1, Number(query.page) || 1)
  const per = Math.min(100, Math.max(1, Number(query.per) || 25))

  const { select, orderBy, whereSql, params } = buildLeadsQuery(f)
  const pool = getPool()

  // One scan+sort per unique filter combination: fetch the ordered cnpj list
  // once (capped at 100k), cache it, and serve every page from the cache with
  // cheap per-cnpj index lookups. Also gives the exact total for free.
  // bump the version whenever filter semantics change, so stale cached
  // cnpj lists (which survive dev HMR) can't serve outdated results
  const key = 'v2:' + JSON.stringify(f)
  let hit = getCachedSearch(key)
  if (!hit) {
    const idSql = `SELECT cnpj FROM leads ${whereSql}\n${orderBy}\nLIMIT 100001`
    const { rows } = await pool.query(idSql, params)
    const capped = rows.length > 100000
    const cnpjs = rows.slice(0, 100000).map(r => r.cnpj as string)
    setCachedSearch(key, cnpjs, capped)
    hit = { cnpjs, capped, at: Date.now() }
  }

  const slice = hit.cnpjs.slice((page - 1) * per, (page - 1) * per + per)
  let rows: unknown[] = []
  if (slice.length) {
    const pageSql = `${select}\n${whereSql ? 'AND' : 'WHERE'} cnpj = ANY($${params.length + 1})`
    const data = await pool.query(pageSql, [...params, slice])
    const order = new Map(slice.map((c, i) => [c, i]))
    rows = data.rows.sort((a, b) => (order.get(a.cnpj) ?? 0) - (order.get(b.cnpj) ?? 0))
  }

  return {
    total: hit.cnpjs.length,
    capped: hit.capped,
    page,
    per,
    rows,
  }
})
