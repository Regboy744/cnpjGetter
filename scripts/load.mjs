// Streams each downloaded zip straight into Postgres via COPY (no unzip to disk).
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import unzipper from 'unzipper'
import copyStreams from 'pg-copy-streams'
import { connect, log } from './lib/db.mjs'

const DATA_DIR = path.join(import.meta.dirname, '..', 'data')
const month = process.env.CNPJ_MONTH || fs.readFileSync(path.join(DATA_DIR, 'CURRENT_MONTH'), 'utf8').trim()
const dir = path.join(DATA_DIR, 'zips', month)

const TABLES = [
  { table: 'cnaes', zips: ['Cnaes.zip'] },
  { table: 'municipios', zips: ['Municipios.zip'] },
  { table: 'naturezas', zips: ['Naturezas.zip'] },
  { table: 'empresas', zips: Array.from({ length: 10 }, (_, i) => `Empresas${i}.zip`) },
  { table: 'estabelecimentos', zips: Array.from({ length: 10 }, (_, i) => `Estabelecimentos${i}.zip`) },
  { table: 'socios', zips: Array.from({ length: 10 }, (_, i) => `Socios${i}.zip`) },
]

// Postgres text cannot hold NUL bytes; strip them if the source has any.
const stripNul = () => new Transform({
  transform(chunk, _enc, cb) {
    cb(null, chunk.includes(0) ? Buffer.from(chunk.filter(b => b !== 0)) : chunk)
  },
})

// SKIP_ZIPS=Estabelecimentos0.zip lets a partial download proceed; load the
// skipped part later with APPEND_ZIPS (no truncate) once it finishes.
const skip = new Set((process.env.SKIP_ZIPS || '').split(',').map(s => s.trim()).filter(Boolean))
const append = (process.env.APPEND_ZIPS || '').split(',').map(s => s.trim()).filter(Boolean)

const db = await connect()
await db.query(`SET maintenance_work_mem = '512MB'`)

const plan = append.length
  ? TABLES.map(t => ({ ...t, zips: t.zips.filter(z => append.includes(z)), truncate: false }))
      .filter(t => t.zips.length)
  : TABLES.map(t => ({ ...t, zips: t.zips.filter(z => !skip.has(z)), truncate: true }))

for (const { table, zips, truncate } of plan) {
  if (truncate) await db.query(`TRUNCATE ${table}`)
  for (const zip of zips) {
    const file = path.join(dir, zip)
    if (!fs.existsSync(file)) {
      log(`MISSING ${zip} — run "npm run db:download" first`)
      process.exit(1)
    }
    const archive = await unzipper.Open.file(file)
    const entry = archive.files.find(f => f.type === 'File')
    if (!entry) throw new Error(`no file entry inside ${zip}`)
    log(`loading ${zip} (${(entry.uncompressedSize / 1e6).toFixed(0)} MB csv) -> ${table}`)
    const copy = db.query(copyStreams.from(
      `COPY ${table} FROM STDIN (FORMAT csv, DELIMITER ';', QUOTE '"', ENCODING 'LATIN1')`,
    ))
    await pipeline(entry.stream(), stripNul(), copy)
  }
  const { rows: [{ n }] } = await db.query(`SELECT count(*)::bigint AS n FROM ${table}`)
  log(`${table}: ${Number(n).toLocaleString('en-US')} rows`)
}

log('load complete — now run "npm run db:index" to build the leads table')
await db.end()
