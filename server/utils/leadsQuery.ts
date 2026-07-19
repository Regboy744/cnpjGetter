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

// 'contab' covers contabil/contabeis/contab*; 'contad' covers contador(es)
const ACCOUNTANT_DOMAINS = ['contab', 'contad', 'maismei']

export function buildLeadsQuery(f: LeadFilters) {
  const params: unknown[] = []
  const p = (v: unknown) => { params.push(v); return `$${params.length}` }
  const where: string[] = []

  if (f.uf.length) where.push(`uf = ANY(${p(f.uf)})`)
  if (f.city) where.push(`f_norm(municipio) LIKE ${p('%' + f.city + '%')}`)
  if (f.porte.length) where.push(`porte = ANY(${p(f.porte)})`)
  if (f.matriz) where.push(`matriz_filial = '1'`)
  if (f.cel) where.push(`celular`)
  if (f.de.length === 8) where.push(`data_inicio_atividade >= ${p(f.de)}`)
  if (f.ate.length === 8) where.push(`data_inicio_atividade <= ${p(f.ate)}`)
  if (f.nova) where.push(`nova`)
  if (f.site) where.push(`dominio IS NOT NULL`)
  if (f.email) where.push(`has_email`)
  if (f.noacc) {
    // statistical flag: same address on many unrelated companies = accountant/platform inbox
    where.push(`NOT email_compartilhado`)
    for (const d of ACCOUNTANT_DOMAINS) {
      where.push(`(email IS NULL OR email NOT LIKE ${p('%' + d + '%')})`)
    }
  }
  for (const kw of f.neg) where.push(`nome_norm NOT LIKE ${p('%' + kw + '%')}`)

  const nameMatch = f.q.map(kw => `nome_norm LIKE ${p('%' + kw + '%')}`)
  const cnaePrim = f.cnae.length ? [`cnae_fiscal = ANY(${p(f.cnae)})`] : []
  const cnaeSec = f.cnae.map(c => `cnae_fiscal_secundaria LIKE ${p('%' + c + '%')}`)
  const matchers = [...nameMatch, ...cnaePrim, ...cnaeSec]
  if (matchers.length) where.push(`(${matchers.join(' OR ')})`)

  // confidence tier: name hit beats secondary-CNAE beats primary-CNAE-only
  let conf = `NULL`
  if (nameMatch.length || cnaePrim.length) {
    const cases: string[] = []
    if (nameMatch.length) cases.push(`WHEN ${nameMatch.join(' OR ')} THEN 'ALTA'`)
    if (cnaeSec.length) cases.push(`WHEN ${cnaeSec.join(' OR ')} THEN 'MEDIA'`)
    if (cnaePrim.length) cases.push(`WHEN ${cnaePrim.join(' OR ')} THEN 'BAIXA'`)
    conf = `CASE ${cases.join(' ')} END`
  }
  // confidence-tier filter only makes sense when something computes a tier
  if (f.conf.length && f.conf.length < 3 && conf !== 'NULL') {
    where.push(`(${conf}) = ANY(${p(f.conf)})`)
  }

  const whereSql = where.length ? `WHERE ${where.join('\n  AND ')}` : ''
  const select = `
SELECT cnpj, razao_social, nome_fantasia, matriz_filial, data_inicio_atividade,
       cnae_fiscal, cnae_descricao, uf, municipio, telefone1, telefone2, celular,
       email, dominio, porte, capital_social, nova, ${conf} AS confianca
FROM leads
${whereSql}`
  // Without matchers the confidence CASE is a constant — drop it so the
  // (razao_social, cnpj) btree can serve the ORDER BY and pagination stops
  // after offset+limit rows instead of sorting every matching row.
  const orderBy = matchers.length
    ? `ORDER BY CASE ${conf} WHEN 'ALTA' THEN 0 WHEN 'MEDIA' THEN 1 WHEN 'BAIXA' THEN 2 ELSE 3 END, razao_social, cnpj`
    : `ORDER BY razao_social, cnpj`
  return { select, orderBy, whereSql, params }
}
