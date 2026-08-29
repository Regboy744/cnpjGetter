// CSV export of the current filter, capped at 50k rows.
// Layout follows the user's import template (modelo-importacao):
// email,razao_social,nome_fantasia,cnpj,porte,cnae,uf,municipio,
// data_inicio_atividade,telefone1,telefone2,celular,website
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const f = parseFilters(query as Record<string, unknown>)
  const pool = getPool()
  await resolveCity(pool, f)
  const { select, orderBy, whereSql, params, confExpr } = buildLeadsQuery(f)

  // buildLeadsQuery no longer filters by confianca in SQL (leads.get.ts
  // narrows it in memory instead — see baseCacheKey) — export has no cached
  // id list to filter, so it re-applies the tier restriction here.
  const narrowConf = f.conf.length > 0 && f.conf.length < 3 && confExpr !== 'NULL'
  const exportSql = narrowConf
    ? `${select}\n${whereSql ? 'AND' : 'WHERE'} (${confExpr}) = ANY($${params.length + 1})\n${orderBy}\nLIMIT 50000`
    : `${select}\n${orderBy}\nLIMIT 50000`
  const exportParams = narrowConf ? [...params, f.conf] : params
  const { rows } = await pool.query(exportSql, exportParams)

  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const fmtDate = (d: string | null) =>
    d && d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : ''
  const fmtTel = (t: string | null) => (t || '').replace(/\D/g, '')

  const header = ['email', 'razao_social', 'nome_fantasia', 'cnpj', 'porte', 'cnae', 'uf',
    'municipio', 'data_inicio_atividade', 'telefone1', 'telefone2', 'celular', 'website']
  const csv = [header.join(',')]
  for (const r of rows as Record<string, string | null>[]) {
    csv.push([
      esc(r.email),
      esc(r.razao_social),
      esc(r.nome_fantasia),
      esc(r.cnpj),
      esc(r.porte),
      esc(r.cnae_fiscal),
      esc(r.uf),
      esc(r.municipio),
      fmtDate(r.data_inicio_atividade),
      fmtTel(r.telefone1),
      fmtTel(r.telefone2),
      r.celular ? 'sim' : 'nao',
      r.dominio ? `https://${r.dominio}` : '---',
    ].join(','))
  }

  setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setHeader(event, 'Content-Disposition', `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.csv"`)
  // BOM so Excel and importers read the accents correctly
  return '﻿' + csv.join('\n')
})
