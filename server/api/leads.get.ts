const ID_CAP = 10000     // ordered cnpjs cached per search: 400 pages of 25
const COUNT_CAP = 100001 // count is exact up to 100k, then shown as "100.000+"

import { embedMany } from '../utils/semantic'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const f = parseFilters(query as Record<string, unknown>)
  const page = Math.max(1, Number(query.page) || 1)
  const per = Math.min(100, Math.max(1, Number(query.per) || 25))

  // Each keyword term embedded on its own, never joined into one string —
  // embedding "termA, termB" as a single text averages the meanings into
  // junk (see CLAUDE.md gotcha). Scored per-row via GREATEST over terms.
  let qVecs: number[][] = []
  if (f.q.length > 0) {
    qVecs = await embedMany(f.q)
  }

  const pool = getPool()
  await resolveCity(pool, f)
  const { select, orderBy, whereSql, params, whereParamCount, confExpr } = buildLeadsQuery(f, qVecs)

  // One scan per unique filter combination (conf tier excluded from the key —
  // see baseCacheKey), then every page is served from the cache. The ordered
  // id fetch stops at ID_CAP (cheap); the count runs in parallel without
  // ORDER BY (also cheap — no sort, bitmap-friendly).
  const key = baseCacheKey(f)
  let hit = getCachedSearch(key)
  if (!hit) {
    const idSql = `SELECT cnpj, (${confExpr}) AS confianca FROM leads ${whereSql}\n${orderBy}\nLIMIT ${ID_CAP}`
    const countSql = `SELECT count(*)::int AS n FROM (SELECT 1 FROM leads ${whereSql} LIMIT ${COUNT_CAP}) t`
    const [ids, count] = await Promise.all([
      pool.query(idSql, params),
      pool.query(countSql, params.slice(0, whereParamCount)),
    ])
    const n = count.rows[0].n as number
    hit = {
      cnpjs: ids.rows.map(r => ({ cnpj: r.cnpj as string, confianca: r.confianca as string | null })),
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
      pool.query(`SELECT count(*)::bigint AS n FROM leads ${whereSql}`, params.slice(0, whereParamCount))
        .then((r) => {
          entry.total = Number(r.rows[0].n)
          entry.capped = false
        })
        .catch((e) => { console.error('[count] exact count failed:', e) })
        .finally(() => { entry.counting = false })
    }
  }

  // Confianca is a per-row property, not a search term — filtering it here
  // (over the already-cached, already-ordered id list) means toggling a tier
  // checkbox never re-runs the scan+sort, only this in-memory pass.
  // confExpr is the literal 'NULL' when there's no q/cnae to derive a tier
  // from at all — same case the SQL-level filter used to skip (a tier
  // restriction against a column that's always NULL matches nothing)
  const narrowConf = f.conf.length > 0 && f.conf.length < 3 && confExpr !== 'NULL'
  const tierSet = narrowConf ? new Set(f.conf) : null
  const ids = tierSet ? hit.cnpjs.filter(r => tierSet.has(r.confianca ?? '')) : hit.cnpjs

  // Total for a narrowed tier subset: cached separately (key includes conf,
  // unlike baseCacheKey), still cheap since it's a count with no ORDER BY —
  // but on a broad search the subset itself can top COUNT_CAP too, so it
  // gets the exact same background-exact-count + poll treatment as the base
  // total below. Skipping that follow-up here previously meant "100.000+"
  // never resolved to a real number once confiança was narrowed.
  const confKey = narrowConf ? 'v6:conf:' + JSON.stringify(f) : null
  let confHit = confKey ? getCachedSearch(confKey) : null
  if (narrowConf && !confHit) {
    // confExpr can reference the vector-similarity score (see buildLeadsQuery),
    // whose params live past whereParamCount — must use the full params
    // array here, not the whereSql-only slice, or those placeholders dangle
    const confWhere = `${whereSql ? whereSql + ' AND' : 'WHERE'} (${confExpr}) = ANY($${params.length + 1})`
    const confParams = [...params, f.conf]
    const confCountSql = `SELECT count(*)::int AS n FROM (SELECT 1 FROM leads ${confWhere} LIMIT ${COUNT_CAP}) t`
    const r = await pool.query(confCountSql, confParams)
    const n = r.rows[0].n as number
    confHit = {
      cnpjs: [],
      total: Math.min(n, COUNT_CAP - 1),
      capped: n >= COUNT_CAP,
      at: Date.now(),
    }
    confHit = setCachedSearch(confKey!, confHit)
    if (confHit.capped) {
      const entry = confHit
      entry.counting = true
      pool.query(`SELECT count(*)::bigint AS n FROM leads ${confWhere}`, confParams)
        .then((r) => { entry.total = Number(r.rows[0].n); entry.capped = false })
        .catch((e) => { console.error('[count] exact conf count failed:', e) })
        .finally(() => { entry.counting = false })
    }
  }

  const total = narrowConf ? confHit!.total : hit.total
  const capped = narrowConf ? confHit!.capped : hit.capped
  const counting = narrowConf ? !!confHit!.counting : !!hit.counting

  const start = (page - 1) * per
  let rows: { cnpj: string }[] = []
  if (start < ids.length) {
    const slice = ids.slice(start, start + per).map(r => r.cnpj)
    const pageSql = `${select}\n${whereSql ? 'AND' : 'WHERE'} cnpj = ANY($${params.length + 1})`
    const data = await pool.query(pageSql, [...params, slice])
    const order = new Map(slice.map((c, i) => [c, i]))
    rows = data.rows.sort((a, b) => (order.get(a.cnpj) ?? 0) - (order.get(b.cnpj) ?? 0))
  } else if (start < total) {
    // beyond the cached ids (rare: page > 400) — fall back to a direct scan
    const deepSql = narrowConf
      ? `${select}\n${whereSql ? 'AND' : 'WHERE'} (${confExpr}) = ANY($${params.length + 1})\n${orderBy}\nLIMIT ${per} OFFSET ${start}`
      : `${select}\n${orderBy}\nLIMIT ${per} OFFSET ${start}`
    const deepParams = narrowConf ? [...params, f.conf] : params
    rows = (await pool.query(deepSql, deepParams)).rows
  }

  return { total, capped, counting, page, per, rows }
})
