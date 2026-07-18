import pg from 'pg'

export function dbConfig(database = process.env.PGDATABASE || 'cnpj') {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL }
  // default: local unix socket (peer auth), database "cnpj"
  return { host: process.env.PGHOST || '/var/run/postgresql', database }
}

export async function connect(database) {
  const client = new pg.Client(dbConfig(database))
  await client.connect()
  return client
}

export function log(...args) {
  console.log(new Date().toISOString().slice(11, 19), ...args)
}
