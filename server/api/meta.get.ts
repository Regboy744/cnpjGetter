// DB status for the UI banner: is the leads table there, and how big is it?
export default defineEventHandler(async () => {
  try {
    const pool = getPool()
    const { rows } = await pool.query(
      `SELECT coalesce((SELECT reltuples::bigint FROM pg_class WHERE relname = 'leads'), -1) AS n`,
    )
    const n = Number(rows[0].n)
    let fechadas = 0
    try {
      const f = await pool.query(`SELECT count(*)::bigint AS f FROM fechadas`)
      fechadas = Number(f.rows[0].f)
    } catch { /* table not created yet */ }
    return { ready: n >= 0, count: Math.max(0, n), fechadas }
  } catch (err) {
    return { ready: false, count: 0, error: (err as Error).message }
  }
})
