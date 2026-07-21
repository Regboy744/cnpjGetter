const ID_CAP = 10000     // ordered cnpjs cached per search: 400 pages of 25
const COUNT_CAP = 100001 // count is exact up to 100k, then shown as "100.000+"

import { embedQuery } from '../utils/semantic'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const f = parseFilters(query as Record<string, unknown>)
  const page = Math.max(1, Number(query.page) || 1)
  const per = Math.min(100, Math.max(1, Number(query.per) || 25))

  let qVec: number[] | null = null
  if (f.q.length > 0) {
    const qStr = f.q.join(', ')
    qVec = await embedQuery(qStr)
  }

  const pool = getPool()
  await resolveCity(pool, f)
  const { select, orderBy, whereSql, params } = buildLeadsQuery(f, qVec)

  // One scan per unique filter combination, then every page is served from
  // the cache. The ordered id fetch stops at ID_CAP (cheap); the count runs
  // in parallel without ORDER BY (also cheap — no sort, bitmap-friendly).
  const key = 'v4:' + JSON.stringify(f)
  let hit = getCachedSearch(key)
  if (!hit) {
    const idSql = `SELECT cnpj FROM leads ${whereSql}\n${orderBy}\nLIMIT ${ID_CAP}`
    const countSql = `SELECT count(*)::int AS n FROM (SELECT 1 FROM leads ${whereSql} LIMIT ${COUNT_CAP}) t`
    const [ids, count] = await Promise.all([
      pool.query(idSql, params),
      pool.query(countSql, params),
    ])
    const n = count.rows[0].n as number
    hit = {
      cnpjs: ids.rows.map(r => r.cnpj as string),
      total: Math.min(n, COUNT_CAP - 1),
      capped: n >= COUNT_CAP,
      at: Date.now(),
    }
    hit = setCachedSearch(key, hit)
    if (hit.capped) {
      // exact count in the background (can take 10-30s on broad filters);
      // the UI shows "100.000+" and polls /api/count until this lands
      const entry = hit
      entry.counting = true
      pool.query(`SELECT count(*)::bigint AS n FROM leads ${whereSql}`, params)
        .then((r) => {
          entry.total = Number(r.rows[0].n)
          entry.capped = false
        })
        .catch((e) => { console.error('[count] exact count failed:', e) })
        .finally(() => { entry.counting = false })
    }
  }

  const start = (page - 1) * per
  let rows: { cnpj: string }[] = []
  if (start < hit.cnpjs.length) {
    const slice = hit.cnpjs.slice(start, start + per)
    const pageSql = `${select}\n${whereSql ? 'AND' : 'WHERE'} cnpj = ANY($${params.length + 1})`
    const data = await pool.query(pageSql, [...params, slice])
    const order = new Map(slice.map((c, i) => [c, i]))
    rows = data.rows.sort((a, b) => (order.get(a.cnpj) ?? 0) - (order.get(b.cnpj) ?? 0))
  } else if (start < hit.total) {
    // beyond the cached ids (rare: page > 400) — fall back to a direct scan
    const deepSql = `${select}\n${orderBy}\nLIMIT ${per} OFFSET ${start}`
    rows = (await pool.query(deepSql, params)).rows
  }

  return { total: hit.total, capped: hit.capped, counting: !!hit.counting, page, per, rows }
})
