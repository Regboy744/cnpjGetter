// Semantic search over CNAE descriptions + keyword synonyms, both via the
// local Ollama server. Vectors come from cnae_vecs (built by npm run db:embed).

const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434'
const EMBED_MODEL = process.env.EMBED_MODEL || 'bge-m3'
const CHAT_MODEL = process.env.CHAT_MODEL || 'qwen3.5:9b'

interface CnaeVec { codigo: string, descricao: string, vec: number[], norm: number }

const g = globalThis as unknown as { __cnaeVecs?: CnaeVec[] }

type Pool = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }

async function loadVecs(pool: Pool): Promise<CnaeVec[]> {
  if (g.__cnaeVecs) return g.__cnaeVecs
  const { rows } = await pool.query(
    `SELECT codigo, descricao, vec FROM cnae_vecs WHERE model = $1`, [EMBED_MODEL],
  )
  g.__cnaeVecs = rows.map((r) => {
    const vec = r.vec as number[]
    return {
      codigo: r.codigo as string,
      descricao: r.descricao as string,
      vec,
      norm: Math.sqrt(vec.reduce((s, x) => s + x * x, 0)),
    }
  })
  return g.__cnaeVecs
}

async function embed(text: string): Promise<number[]> {
  const res = await fetch(`${OLLAMA}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: EMBED_MODEL, input: text, keep_alive: '30m' }),
  }).catch(() => null)
  if (!res || !res.ok) {
    throw createError({
      statusCode: 503,
      message: `Ollama indisponível (modelo ${EMBED_MODEL}). Rode: ollama pull ${EMBED_MODEL}`,
    })
  }
  const { embeddings } = await res.json() as { embeddings: number[][] }
  return embeddings[0]
}

export async function suggestCnaes(pool: Pool, q: string, topK = 12) {
  const [vecs, qv] = await Promise.all([loadVecs(pool), embed(q)])
  if (!vecs.length) {
    throw createError({
      statusCode: 503,
      message: 'Embeddings dos CNAEs ainda não foram gerados. Rode: npm run db:embed',
    })
  }
  const qnorm = Math.sqrt(qv.reduce((s, x) => s + x * x, 0))
  return vecs
    .map((c) => {
      let dot = 0
      for (let i = 0; i < qv.length; i++) dot += qv[i] * c.vec[i]
      return { codigo: c.codigo, descricao: c.descricao, score: dot / (qnorm * c.norm) }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
}

// Asks the local chat model for terms that actually appear in company names of
// the niche — the way to catch companies whose name says "PREVENCAO DE
// ACIDENTES" when the user searched "segurança do trabalho".
export async function suggestKeywords(q: string): Promise<string[]> {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CHAT_MODEL,
      stream: false,
      keep_alive: '30m',
      think: false, // qwen3.5 is a thinking model — without this it spends all tokens reasoning and returns empty content
      format: { type: 'array', items: { type: 'string' }, maxItems: 12 },
      options: { temperature: 0.4, num_predict: 400 },
      messages: [{
        role: 'user',
        content: `Você ajuda a montar buscas por razão social de empresas brasileiras. Nicho: "${q}".
Liste de 8 a 12 termos (1 a 3 palavras) ESPECÍFICOS desse nicho que aparecem em nomes de empresas: sinônimos, siglas usadas no Brasil e serviços típicos.
Regras: apenas termos que identificam o nicho — nada genérico como CONSULTORIA, SERVICOS, TREINAMENTO, GESTAO; siglas brasileiras corretas; palavras reais do português, sem inventar; MAIÚSCULAS e SEM acentos.
Exemplo para o nicho "energia solar": ["ENERGIA SOLAR","FOTOVOLTAICA","PAINEIS SOLARES","ENERGIA FOTOVOLTAICA","USINA SOLAR"].
Responda apenas o array JSON.`,
      }],
    }),
  }).catch(() => null)
  if (!res || !res.ok) {
    throw createError({
      statusCode: 503,
      message: `Ollama indisponível (modelo ${CHAT_MODEL}).`,
    })
  }
  const data = await res.json() as { message: { content: string } }
  try {
    const arr = JSON.parse(data.message.content) as string[]
    return arr.map(s => norm(String(s))).filter(s => s.length >= 3).slice(0, 12)
  } catch {
    return []
  }
}
