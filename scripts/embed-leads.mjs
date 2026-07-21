// Embeds companies (Razão Social + Nome Fantasia + CNAE) with a local Ollama model.
// This runs on chunks of the leads table.
// Run: npm run db:embed:leads
import { connect, log } from './lib/db.mjs'

const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434'
const MODEL = process.env.EMBED_MODEL || 'bge-m3'
const BATCH = 512 // Adjust based on your 5070 Ti memory (could go up to 1024 or 2048)

const db = await connect()

// 1. Enable pgvector
await db.query('CREATE EXTENSION IF NOT EXISTS vector')

// 2. Add the vector column to the leads table
await db.query(`ALTER TABLE leads ADD COLUMN IF NOT EXISTS vec vector(1024)`)

// 3. (Optional but recommended) Create an HNSW index to make searches fast
// Note: Building the index on 20M rows takes time, usually best to build AFTER embedding.
// For now, we will create it if it doesn't exist, but it might take a while if table is full.
await db.query(`
  CREATE INDEX IF NOT EXISTS leads_vec_idx 
  ON leads USING hnsw (vec vector_cosine_ops)
`)

log(`Counting pending leads...`)
const { rows: [{ count }] } = await db.query(`SELECT count(*)::int as count FROM leads WHERE vec IS NULL`)
const pendingCount = Number(count)

if (pendingCount === 0) {
  log(`All leads are embedded!`)
  await db.end()
  process.exit(0)
}

log(`Embedding ${pendingCount} companies with ${MODEL}...`)

let processed = 0
while (true) {
  const { rows: batch } = await db.query(`
    SELECT cnpj, razao_social, nome_fantasia, cnae_descricao 
    FROM leads 
    WHERE vec IS NULL 
    LIMIT $1
  `, [BATCH])

  if (batch.length === 0) break

  const inputs = batch.map(r => {
    const parts = [
      r.razao_social || '',
      r.nome_fantasia ? `Nome Fantasia: ${r.nome_fantasia}` : '',
      r.cnae_descricao ? `Atividade: ${r.cnae_descricao}` : ''
    ]
    return parts.filter(Boolean).join('. ')
  })

  const res = await fetch(`${OLLAMA}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, input: inputs }),
  })

  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`)
  const { embeddings } = await res.json()

  // Start a transaction for bulk update
  await db.query('BEGIN')
  for (let j = 0; j < batch.length; j++) {
    await db.query(
      `UPDATE leads SET vec = $1::vector WHERE cnpj = $2`,
      [JSON.stringify(embeddings[j]), batch[j].cnpj]
    )
  }
  await db.query('COMMIT')

  processed += batch.length
  log(`  ${processed}/${pendingCount}`)
}

log('done')
await db.end()
