// Semantic search over CNAE descriptions + keyword synonyms, both via the
// local Ollama server. Vectors come from cnae_vecs (built by npm run db:embed).

const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434'
const EMBED_MODEL = process.env.EMBED_MODEL || 'bge-m3'
const CHAT_MODEL = process.env.CHAT_MODEL || 'qwen3.6:latest'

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

export async function embedMany(texts: string[]): Promise<number[][]> {
  const res = await fetch(`${OLLAMA}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: EMBED_MODEL, input: texts, keep_alive: '30m' }),
  }).catch(() => null)
  if (!res || !res.ok) {
    throw createError({
      statusCode: 503,
      message: `Ollama indisponível (modelo ${EMBED_MODEL}). Rode: ollama pull ${EMBED_MODEL}`,
    })
  }
  const { embeddings } = await res.json() as { embeddings: number[][] }
  return embeddings
}

export async function embedQuery(q: string): Promise<number[] | null> {
  const vecs = await embedMany([q])
  return vecs ? vecs[0] : null
}

// The query field is a comma-separated list of terms: each term is embedded on
// its own and a CNAE scores by its best-matching term. Embedding the whole
// list as one text averages the meanings away into "generic services".
export async function suggestCnaes(pool: Pool, q: string, topK = 12) {
  const terms = q.split(',').map(s => s.trim()).filter(Boolean).slice(0, 40)
  if (!terms.length) terms.push(q)
  const [vecs, qvs] = await Promise.all([loadVecs(pool), embedMany(terms)])
  if (!vecs.length) {
    throw createError({
      statusCode: 503,
      message: 'Embeddings dos CNAEs ainda não foram gerados. Rode: npm run db:embed',
    })
  }
  const queries = qvs.map((qv, i) => ({
    term: terms[i],
    vec: qv,
    norm: Math.sqrt(qv.reduce((s, x) => s + x * x, 0)),
  }))
  const ranked = vecs
    .map((c) => {
      let best = -1
      let bestTerm = ''
      for (const { term, vec, norm } of queries) {
        let dot = 0
        for (let i = 0; i < vec.length; i++) dot += vec[i] * c.vec[i]
        const score = dot / (norm * c.norm)
        if (score > best) { best = score; bestTerm = term }
      }
      return { codigo: c.codigo, descricao: c.descricao, score: best, termo: bestTerm }
    })
    .sort((a, b) => b.score - a.score)

  // Embeddings on short phrases lean lexical ("consultoria em X" matches every
  // "Consultoria em Y" CNAE), so the chat model grades each top candidate
  // 0/1/2 and only plausible activities (nota >= 1) survive. Grading every
  // item beats free selection: qwen3.5 judges far better when forced to
  // pronounce on each candidate than when picking from a list.
  const candidates = ranked.slice(0, 24)
  const notas = await rerankCnaes(q, candidates).catch(() => null)
  if (!notas) return candidates.slice(0, topK)
  return candidates
    .filter(c => (notas.get(c.codigo) ?? 0) >= 1)
    .sort((a, b) => (notas.get(b.codigo)! - notas.get(a.codigo)!) || (b.score - a.score))
    .slice(0, topK + 6)
}

type Candidate = { codigo: string, descricao: string, score: number, termo: string }

async function rerankCnaes(q: string, candidates: Candidate[]): Promise<Map<string, number> | null> {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: CHAT_MODEL,
      stream: false,
      keep_alive: '30m',
      think: false,
      format: {
        type: 'array',
        items: {
          type: 'object',
          properties: { codigo: { type: 'string' }, nota: { type: 'integer' } },
          required: ['codigo', 'nota'],
        },
      },
      options: { temperature: 0, num_predict: 1500 },
      messages: [{
        role: 'user',
        content: `O usuário procura empresas brasileiras do nicho: "${q.slice(0, 400)}".
Avalie cada atividade CNAE candidata abaixo. Nota 2 = empresa desse nicho claramente exerce essa atividade; 1 = possível, mas ambígua; 0 = outro setor (só tem palavras parecidas).
${candidates.map(c => `${c.codigo}: ${c.descricao}`).join('\n')}
Responda um array JSON com um objeto por candidata: {"codigo": "...", "nota": 0|1|2}.`,
      }],
    }),
  }).catch(() => null)
  if (!res || !res.ok) return null
  const data = await res.json() as { message: { content: string } }
  try {
    const arr = JSON.parse(data.message.content) as { codigo: string, nota: number }[]
    return new Map(arr.map(x => [String(x.codigo).replace(/\D/g, ''), x.nota]))
  } catch {
    return null
  }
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
      format: { type: 'array', items: { type: 'string' }, maxItems: 40 },
      options: { temperature: 0.5, num_predict: 1200 },
      messages: [{
        role: 'user',
        content: `Você é um especialista em inteligência de mercado e banco de dados de CNPJs no Brasil. 
O usuário quer encontrar empresas que atuam no nicho: "${q}".

Sua tarefa é gerar uma lista exaustiva com 30 TERMOS DE BUSCA (de 1 a 5 palavras cada) para encontrar essas empresas. 
Pense profundamente no vocabulário técnico e comercial usado EXCLUSIVAMENTE por esse nicho.

A sua lista DEVE cobrir:
1. Nomes óbvios e diretos que definem o nicho.
2. Serviços específicos, produtos ou atividades-fim prestadas por essas empresas.
3. Siglas, Normas, Certificados, Regulações e Documentos comuns do setor (jargões técnicos que definem a área).
4. Profissionais e especialidades típicas desse mercado.

REGRA CRÍTICA: NÃO gere termos genéricos corporativos (como "CONSULTORIA", "ASSESSORIA", "PLANEJAMENTO", "GESTAO") de forma isolada. Eles DEVEM vir acompanhados do assunto específico do nicho.

Responda APENAS UM ARRAY JSON contendo as 30 strings em MAIÚSCULAS e SEM ACENTOS. Nenhuma palavra a mais.`,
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
    return arr.map(s => String(s).normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().trim()).filter(s => s.length >= 3).slice(0, 30)
  } catch {
    return []
  }
}
