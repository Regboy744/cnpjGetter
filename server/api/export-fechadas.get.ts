// CSV of companies that disappeared between snapshots (closed / no longer ATIVA).
export default defineEventHandler(async (event) => {
  const { rows } = await getPool().query(
    `SELECT * FROM fechadas ORDER BY fechada_em DESC, razao_social LIMIT 200000`,
  )

  const cols = ['cnpj', 'razao_social', 'nome_fantasia', 'municipio', 'uf', 'cnae_fiscal',
    'cnae_descricao', 'telefone1', 'telefone2', 'email', 'data_inicio_atividade', 'fechada_em']
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v)
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = [cols.join(',')]
  for (const r of rows) csv.push(cols.map(c => esc((r as Record<string, unknown>)[c])).join(','))

  setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setHeader(event, 'Content-Disposition', `attachment; filename="fechadas-${new Date().toISOString().slice(0, 10)}.csv"`)
  return csv.join('\n')
})
