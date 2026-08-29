// Turns the UI filters into a parameterized SQL query against the leads table.

export interface LeadFilters {
  q: string[]        // positive name keywords (any match)
  neg: string[]      // negative name keywords (none may match)
  cnae: string[]     // CNAE codes (primary or secondary)
  uf: string[]
  city: string
  porte: string[]
  email: boolean     // require an email
  noacc: boolean     // drop accountant/shared emails
  matriz: boolean    // only headquarters
  cel: boolean       // only mobile phone1
  de: string         // opened on/after (YYYYMMDD)
  ate: string        // opened on/before (YYYYMMDD)
  nova: boolean      // only companies new in the latest snapshot
  conf: string[]     // confidence tiers to keep (ALTA/MEDIA/BAIXA)
  site: boolean      // only companies with their own corporate domain
  cityNames?: string[] // f.city resolved to exact municipio names (see resolveCity)
}

// accent-strip + uppercase, mirroring f_norm() in the database
export function norm(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().trim()
}

function csv(v: unknown): string[] {
  return String(v ?? '').split(',').map(s => s.trim()).filter(Boolean)
}

export function parseFilters(query: Record<string, unknown>): LeadFilters {
  return {
    q: csv(query.q).map(norm),
    neg: csv(query.neg).map(norm),
    cnae: csv(query.cnae).map(c => c.replace(/\D/g, '')).filter(Boolean),
    uf: csv(query.uf).map(s => s.toUpperCase()).filter(s => /^[A-Z]{2}$/.test(s)),
    city: norm(String(query.city ?? '')),
    porte: csv(query.porte),
    email: query.email !== '0',
    noacc: query.noacc !== '0',
    matriz: query.matriz === '1',
    cel: query.cel === '1',
    de: String(query.de ?? '').replace(/\D/g, '').slice(0, 8),
    ate: String(query.ate ?? '').replace(/\D/g, '').slice(0, 8),
    nova: query.nova === '1',
    conf: csv(query.conf).map(s => s.toUpperCase()).filter(s => ['ALTA', 'MEDIA', 'BAIXA'].includes(s)),
    site: query.site === '1',
  }
}

// Resolve the free-text city filter to exact municipio names against the tiny
// municipios dimension (5.5k rows). Call before buildLeadsQuery.
export async function resolveCity(pool: { query: (sql: string, params: unknown[]) => Promise<{ rows: { descricao: string }[] }> }, f: LeadFilters) {
  if (!f.city) return
  const { rows } = await pool.query(
    `SELECT DISTINCT descricao FROM municipios WHERE f_norm(descricao) LIKE $1 LIMIT 200`,
    ['%' + f.city + '%'],
  )
  f.cityNames = rows.map(r => r.descricao)
}

// 'contab' covers contabil/contabeis/contab*; 'contad' covers contador(es)
const ACCOUNTANT_DOMAINS = ['contab', 'contad', 'maismei']

export function buildLeadsQuery(f: LeadFilters, qVecs: number[][] = []) {
  const params: unknown[] = []
  const p = (v: unknown) => { params.push(v); return `$${params.length}` }
  const where: string[] = []

  if (f.uf.length) where.push(`uf = ANY(${p(f.uf)})`)
  if (f.cityNames) {
    // exact names give the planner correct selectivity estimates (equality on
    // the btree) — substring LIKE here led it into pathological plans
    where.push(f.cityNames.length ? `municipio = ANY(${p(f.cityNames)})` : `false`)
  } else if (f.city) {
    where.push(`f_norm(municipio) LIKE ${p('%' + f.city + '%')}`)
  }
  if (f.porte.length) where.push(`porte = ANY(${p(f.porte)})`)
  if (f.matriz) where.push(`matriz_filial = '1'`)
  if (f.cel) where.push(`celular`)
  if (f.de.length === 8) where.push(`data_inicio_atividade >= ${p(f.de)}`)
  if (f.ate.length === 8) where.push(`data_inicio_atividade <= ${p(f.ate)}`)
  if (f.nova) where.push(`nova`)
  if (f.site) where.push(`dominio IS NOT NULL`)
  // dominio IS NOT NULL already implies has_email AND NOT email_compartilhado
  if (f.email && !f.site) where.push(`has_email`)
  if (f.noacc) {
    // statistical flag: same address on many unrelated companies = accountant/platform inbox
    if (!f.site) where.push(`NOT email_compartilhado`)
    for (const d of ACCOUNTANT_DOMAINS) {
      where.push(`(email IS NULL OR email NOT LIKE ${p('%' + d + '%')})`)
    }
  }
  // Each keyword matches when all its significant words appear in the name,
  // in any order ("SEGURANCA DO TRABALHO" also hits "SEGURANCA E SAUDE DO
  // TRABALHO"). Portuguese connectives are ignored.
  const STOP = new Set(['DE', 'DO', 'DA', 'DOS', 'DAS', 'E', 'EM', 'NO', 'NA', 'NOS', 'NAS', 'PARA', 'COM', 'O', 'A', 'OS', 'AS'])
  const kwGroup = (kw: string) => {
    const words = kw.split(/\s+/).filter(w => w.length >= 2 && !STOP.has(w))
    const list = words.length ? words : [kw]
    return `(${list.map(w => `nome_norm LIKE ${p('%' + w + '%')}`).join(' AND ')})`
  }
  for (const kw of f.neg) where.push(`NOT ${kwGroup(kw)}`)

  // Semantic search only re-ranks; it never replaces the name/CNAE filter —
  // without this, a query with no cnae filter had an empty WHERE matcher and
  // matched the entire table (mirrors the plain-keyword filter below).
  const nameMatch: string[] = f.q.map(kwGroup)

  const cnaePrim = f.cnae.length ? [`cnae_fiscal = ANY(${p(f.cnae)})`] : []
  const cnaeSec = f.cnae.map(c => `cnae_fiscal_secundaria LIKE ${p('%' + c + '%')}`)
  const matchers = [...nameMatch, ...cnaePrim, ...cnaeSec]
  if (matchers.length) where.push(`(${matchers.join(' OR ')})`)

  const whereSql = where.length ? `WHERE ${where.join('\n  AND ')}` : ''
  const whereParamCount = params.length

  // Vector similarity, computed once — before confidence tiering and the
  // select/orderBy branch below — so both can reference the same expression
  // without pushing the query vectors as params twice (a param pushed twice
  // desyncs $N between the different SQL texts idSql/countSql/pageSql each
  // combine {select, whereSql, orderBy} into). Must be pushed after
  // whereParamCount above, or countSql — which only ever uses whereSql —
  // would get handed params it has no placeholders for.
  let scoreExpr: string | null = null
  if (qVecs.length) {
    const vecPs = qVecs.map(v => p(JSON.stringify(v)))
    scoreExpr = `GREATEST(${vecPs.map(vp => `1 - (vec <=> ${vp}::vector)`).join(', ')})`
  }

  // Confidence tier: a direct hit — name text or the company's own PRIMARY
  // declared CNAE — is ALTA; a secondary/side CNAE is MEDIA. When semantic
  // search is active, a high similarity score promotes a row to ALTA too,
  // even without a literal text/code hit (catches synonyms/descriptions the
  // LIKE-based rule can't see — the point of having the embedding at all).
  let conf = `NULL`
  if (nameMatch.length || cnaePrim.length) {
    const altaConds = [...nameMatch, ...cnaePrim]
    const cases: string[] = []
    if (altaConds.length) cases.push(`WHEN ${altaConds.join(' OR ')} THEN 'ALTA'`)
    // 0.45 picked from real score samples on this dataset — genuinely
    // relevant secondary-CNAE-only matches with generic names (e.g. a small
    // safety consultancy with no niche wording in its razão social) land
    // ~0.44-0.49; clearly unrelated kitchen-sink companies land ~0.33-0.44.
    // Not exact — bge-m3 on short PT-BR business text is inherently fuzzy —
    // but it's the right side of the gap seen in sampling, not a guess.
    if (scoreExpr) cases.push(`WHEN ${scoreExpr} >= 0.45 THEN 'ALTA'`)
    if (cnaeSec.length) cases.push(`WHEN ${cnaeSec.join(' OR ')} THEN 'MEDIA'`)
    conf = `CASE ${cases.join(' ')} END`
  }
  // Confidence tier is deliberately NOT filtered into whereSql: it doesn't
  // change row order (it's a property of each row, not a search term), so
  // leads.get.ts caches one conf-agnostic id list per search and narrows by
  // tier in memory — toggling confiança must never re-run the scan+sort.

  // If semantic search is active, return the vector distance and order by it
  let select = ''
  let orderBy = ''

  if (scoreExpr) {
    select = `
SELECT cnpj, razao_social, nome_fantasia, matriz_filial, data_inicio_atividade,
       cnae_fiscal, cnae_descricao, uf, municipio, telefone1, telefone2, celular,
       email, dominio, porte, capital_social, nova, ${conf} AS confianca,
       ${scoreExpr} AS score
FROM leads
${whereSql}`
    orderBy = `ORDER BY ${scoreExpr} DESC`
  } else {
    select = `
SELECT cnpj, razao_social, nome_fantasia, matriz_filial, data_inicio_atividade,
       cnae_fiscal, cnae_descricao, uf, municipio, telefone1, telefone2, celular,
       email, dominio, porte, capital_social, nova, ${conf} AS confianca
FROM leads
${whereSql}`
    orderBy = matchers.length
      ? `ORDER BY CASE ${conf} WHEN 'ALTA' THEN 0 WHEN 'MEDIA' THEN 1 WHEN 'BAIXA' THEN 2 ELSE 3 END, razao_social, cnpj`
      : `ORDER BY razao_social, cnpj`
  }

  return { select, orderBy, whereSql, params, whereParamCount, confExpr: conf }
}

// Cache key for the expensive part (ordered id list + all-tier total) —
// deliberately excludes conf so toggling confiança checkboxes reuses it.
// Bump this prefix whenever confidence-tier RULES change too, not just the
// cache shape — cached rows carry a precomputed confianca value, and the
// leadsCache Map survives Nitro's dev HMR, so a rule change alone won't
// invalidate rows already sitting in memory under the old rule.
export function baseCacheKey(f: LeadFilters): string {
  const { conf: _conf, ...base } = f
  return 'v6:' + JSON.stringify(base)
}
