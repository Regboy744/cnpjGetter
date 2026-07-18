import pg from 'pg'

let pool: pg.Pool | null = null

export function getPool(): pg.Pool {
  if (!pool) {
    // jit=off: our queries are short-lived; JIT compilation adds ~300ms each
    const options = '-c jit=off'
    pool = new pg.Pool(
      process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL, max: 5, options }
        : { host: process.env.PGHOST || '/var/run/postgresql', database: process.env.PGDATABASE || 'cnpj', max: 5, options },
    )
  }
  return pool
}
