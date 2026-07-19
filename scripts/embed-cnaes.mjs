// Embeds every CNAE description with a local Ollama model so /api/suggest can
// rank activities by meaning instead of by exact words. Idempotent: only rows
// missing from cnae_vecs (or embedded with another model) are re-embedded.
// Run: npm run db:embed   (requires `ollama pull bge-m3` once)
import { connect, log } from './lib/db.mjs'

const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434'
const MODEL = process.env.EMBED_MODEL || 'bge-m3'
const BATCH = 64

const db = await connect()

await db.query(`
  CREATE TABLE IF NOT EXISTS cnae_vecs (
    codigo    text PRIMARY KEY,
    descricao text NOT NULL,
    model     text NOT NULL,
    vec       real[] NOT NULL
  )`)

const { rows: pending } = await db.query(`
  SELECT c.codigo, c.descricao FROM cnaes c
  LEFT JOIN cnae_vecs v ON v.codigo = c.codigo AND v.model = $1
  WHERE v.codigo IS NULL
  ORDER BY c.codigo`, [MODEL])

if (!pending.length) {
  log(`cnae_vecs already complete for model ${MODEL}`)
  await db.end()
  process.exit(0)
}
log(`embedding ${pending.length} CNAE descriptions with ${MODEL}...`)

for (let i = 0; i < pending.length; i += BATCH) {
  const batch = pending.slice(i, i + BATCH)
  const res = await fetch(`${OLLAMA}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, input: batch.map(r => r.descricao) }),
  })
  if (!res.ok) throw new Error(`Ollama ${res.status}: ${await res.text()}`)
  const { embeddings } = await res.json()
  for (let j = 0; j < batch.length; j++) {
    await db.query(
      `INSERT INTO cnae_vecs (codigo, descricao, model, vec) VALUES ($1, $2, $3, $4)
       ON CONFLICT (codigo) DO UPDATE SET descricao = $2, model = $3, vec = $4`,
      [batch[j].codigo, batch[j].descricao, MODEL, embeddings[j]],
    )
  }
  log(`  ${Math.min(i + BATCH, pending.length)}/${pending.length}`)
}

log('done')
await db.end()
