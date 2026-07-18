// CNAE autocomplete: search by code prefix or description substring.
export default defineEventHandler(async (event) => {
  const q = String(getQuery(event).q ?? '').trim()
  if (!q) return []
  const pool = getPool()
  const isCode = /^\d+$/.test(q)
  const { rows } = isCode
    ? await pool.query(`SELECT codigo, descricao FROM cnaes WHERE codigo LIKE $1 ORDER BY codigo LIMIT 20`, [q + '%'])
    : await pool.query(
        `SELECT codigo, descricao FROM cnaes WHERE f_norm(descricao) LIKE '%' || f_norm($1) || '%' ORDER BY codigo LIMIT 20`,
        [q],
      )
  return rows
})
