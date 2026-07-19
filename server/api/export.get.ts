// CSV export of the current filter, capped at 50k rows.
export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const f = parseFilters(query as Record<string, unknown>)
  const pool = getPool()
  await resolveCity(pool, f)
  const { select, orderBy, params } = buildLeadsQuery(f)

  const { rows } = await pool.query(`${select}\n${orderBy}\nLIMIT 50000`, params)

  const cols = ['cnpj', 'razao_social', 'nome_fantasia', 'municipio', 'uf', 'cnae_fiscal',
    'cnae_descricao', 'telefone1', 'telefone2', 'celular', 'email', 'dominio', 'porte',
    'data_inicio_atividade', 'nova', 'confianca']
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [cols.join(',')]
  for (const r of rows) csv.push(cols.map(c => esc((r as Record<string, unknown>)[c])).join(','))

  setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setHeader(event, 'Content-Disposition', `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.csv"`)
  return csv.join('\n')
})
