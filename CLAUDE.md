# CLAUDE.md — project guide for AI assistants

Read this before touching anything. It contains the architecture, the setup
checklist for a fresh machine, and gotchas that cost real debugging time.

## What this is

B2B lead finder over the Receita Federal **Dados Abertos CNPJ** (all Brazilian
companies). Local-only: Nuxt 4 + Tailwind v4 + shadcn-vue frontend, PostgreSQL 18,
optional local Ollama for AI suggestions. No external APIs, no secrets, no `.env`
required — every env var has a working default.

The user filters by niche (name keywords + CNAE codes), region, and contact
quality, then exports CSV for outreach. ~28M ATIVA companies, db ≈ 16 GB.

## Fresh-machine setup (in order)

1. **Prereqs**: Node 20+, pnpm 10+ (pnpm only — see Gotchas), PostgreSQL 18
   (unix-socket peer auth), and for the AI features [Ollama](https://ollama.com).
2. **Postgres role** (matches the Linux username, superuser for `CREATE EXTENSION`):
   ```bash
   sudo -u postgres psql -c "CREATE ROLE $(whoami) LOGIN SUPERUSER"
   ```
3. `pnpm install`
4. `pnpm db:schema` — creates db `cnpj` + raw tables.
5. `pnpm pipeline` — download (~6 GB) → COPY-load → build `leads`. Hours on
   first run; every step is resumable. Alternative if migrating from another
   machine: `pg_dump -Fc cnpj` there, `pg_restore` here, skip the pipeline.
6. **Postgres tuning** (defaults are far too conservative; values for a
   64 GB-RAM machine — halve them for 16 GB):
   ```sql
   ALTER SYSTEM SET shared_buffers = '8GB';          -- needs service restart
   ALTER SYSTEM SET effective_cache_size = '48GB';
   ALTER SYSTEM SET work_mem = '128MB';
   ALTER SYSTEM SET random_page_cost = 1.1;          -- SSD
   ALTER SYSTEM SET max_parallel_workers_per_gather = 4;
   SELECT pg_reload_conf();
   ```
7. **AI models**:
   ```bash
   ollama pull bge-m3            # embedder, required for CNAE suggestions
   ollama pull qwen3.5:9b        # default chat model (fits 8 GB VRAM)
   pnpm db:embed                 # embeds the 1,359 CNAE descriptions (~30s)
   ```
   On a GPU with 16 GB VRAM (e.g. RTX 5070 Ti), pull a bigger judge and set
   `CHAT_MODEL` accordingly (e.g. `qwen3.5:32b` quantized) — better rerank and
   keyword quality, zero code changes.
8. `pnpm dev` — serves on **port 3210** (`--port` is baked into the script).

## Env vars (all optional)

- `DATABASE_URL` / `PGHOST` / `PGDATABASE` — default unix socket `/var/run/postgresql`, db `cnpj`
- `OLLAMA_URL` — default `http://localhost:11434`
- `EMBED_MODEL` — default `bge-m3` (re-run `pnpm db:embed` after changing)
- `CHAT_MODEL` — default `qwen3.5:9b`
- `CNPJ_MONTH` — pin a specific `YYYY-MM-DD` snapshot from the mirror

## Architecture map

- `scripts/` — pipeline: `download.mjs` (mirror, resumable), `load.mjs` (stream
  zips → COPY, no unzip to disk), `index.mjs` (builds denormalized `leads`,
  ATIVA-only, `f_norm()` accent-stripped name column, pg_trgm GIN + btree
  indexes, snapshot diff → `nova` flag + `fechadas` archive, then drops raw
  tables), `embed-cnaes.mjs` (CNAE embeddings → `cnae_vecs`, idempotent per model).
- `server/api/leads.get.ts` — the search. One scan per unique filter combo:
  ordered cnpj list (LIMIT 10000) + count (LIMIT 100001) in parallel, cached;
  pages served via `cnpj = ANY(slice)`. If capped at 100k, fires a background
  exact `count(*)` that mutates the cache entry.
- `server/api/count.get.ts` — cache-only poll target for that background count.
- `server/utils/leadsQuery.ts` — filter parsing + SQL builder. Keyword terms are
  split into significant words (Portuguese stopwords dropped), AND-ed as
  trigram LIKEs, terms OR-ed; company passes on name-match OR cnae-match.
  Confiança: name match OR primary CNAE exact match → ALTA (both are direct
  hits on what you searched for); secondary CNAE → MEDIA, unless semantic
  similarity (when searching with keywords) is itself high enough to promote
  it to ALTA too. BAIXA is currently unreachable — kept in `LeadFilters.conf`
  for the UI checkbox, but nothing computes it anymore.
- `server/utils/leadsCache.ts` — in-memory LRU (30 entries, 10 min TTL),
  key `'v6:' + JSON.stringify(filters)` (conf tier excluded from the key —
  see `baseCacheKey`; narrowed-tier totals get their own `'v6:conf:'` entry).
  **Bump the version prefix whenever filter semantics change — including
  what `confianca` computes, not just the cache shape.** The Map survives
  Nitro's dev HMR, so a rule change alone won't invalidate rows already
  cached under the old rule; only a version bump does.
- `server/utils/semantic.ts` — "Sugerir com IA": per-term embedding → cosine
  vs `cnae_vecs` → top-24 → LLM grades each candidate 0/1/2 → nota ≥ 1 shown.
  Also keyword-synonym generation. Suggestions are chips the user clicks;
  they NEVER auto-apply, and the rerank filters only the panel, never search.
- `server/utils/updater.ts` — "Atualizar base" button: runs the pipeline as
  child processes with an in-memory log; UI polls `/api/update` every 5 s.
- `app/app.vue` — the whole UI (single page).

## Gotchas (each one cost real debugging time)

- **pnpm only, never `npm install`.** Mixing them leaves stale real dirs in
  `node_modules` next to pnpm's symlinks; Node resolves the stale copy first
  (an old `@unhead/vue` shadowed the one Nuxt 4.5 needs → `"legacyPlugins"
  is not exported` RollupError). Fix: `rm -rf node_modules .nuxt && pnpm
  install`. Build scripts for `esbuild`/`vue-demi` are pre-approved in
  `pnpm-workspace.yaml` (pnpm ≥10 blocks unapproved postinstalls).
- **qwen3.5 is a thinking model**: every `/api/chat` call MUST pass
  `think: false`, otherwise it burns all `num_predict` tokens on `thinking`
  and returns empty `content` (`done_reason: "length"`). Thinking mode took
  61 s and still returned nothing.
- **Embeddings: never embed a comma-separated list as one text** — the vector
  averages the meanings into junk. Split by comma, embed per term, score each
  CNAE by max cosine over terms.
- **LLM rerank: force per-item 0/1/2 grading** with a JSON-schema `format`
  (array of `{codigo, nota}`, temperature 0). Free "pick the good ones"
  selection kept junk and dropped known-good CNAEs. qwen2.5:7b as judge zeroed
  18/20 valid candidates — don't downgrade the judge model.
- **`setCachedSearch` returns the stored instance** — it spread-copies on
  insert, so mutating the object you passed in never reaches the cache. Always
  `hit = setCachedSearch(key, hit)` before background mutations.
- **Ollama model swaps cost 60–70 s** when VRAM is tight — `keep_alive: '30m'`
  is set on purpose; don't remove it, and don't ping-pong between chat models.
- **TypeScript must stay pinned `~5.9`** — TS 7 breaks Vue SFC type-checking
  (vue-tsc/Volar not compatible). Don't "upgrade" it.
- **Pool sets `-c jit=off`** — JIT added ~300 ms per query on this workload.
- **Source zips contain duplicate cnpjs** (6 last time) — `index.mjs` dedupes
  before the unique index; keep that step.
- **Estabelecimentos0.zip is 2.1 GB** — over the mirror CDN's cache limit, so
  it always downloads slowly from origin. Not a bug.
- The dataset's email/phone is often the **accountant's, not the company's** —
  that's what `email_compartilhado` (statistical flag) and the keyword
  blocklist handle. Keep both.
- The official RFB Nextcloud share is dead; the working source is the
  Casa dos Dados mirror (`dados-abertos-rf-cnpj.casadosdados.com.br`).

## Conventions

- UI copy is Brazilian Portuguese; code/comments in English.
- Everything runs locally — never add a cloud API for the AI features; the
  point is that company data stays on the machine.
- LGPD: emails/phones/partner names are personal data. B2B outreach only,
  no reselling lists.
