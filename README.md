# CNPJ Leads

B2B lead finder built on the Receita Federal **Dados Abertos CNPJ** (public open data).
Downloads the full Brazilian company registry into a local Postgres, then gives you a
web UI to filter by segment (name keywords + CNAE codes), region and contact quality —
and export the result as CSV.

Stack: **Nuxt 4 · Tailwind v4 · shadcn-vue · PostgreSQL**.

## One-time setup

1. Create a Postgres role for your user (needs sudo once):

   ```bash
   sudo -u postgres psql -c "CREATE ROLE carva LOGIN SUPERUSER"
   ```

   (Superuser is used so the pipeline can `CREATE EXTENSION unaccent/pg_trgm`. Local dev only.)

2. Create schema + database:

   ```bash
   npm run db:schema
   ```

3. Download + load the data (≈6 GB download, a few hours total on first run):

   ```bash
   npm run pipeline        # = db:download + db:load + db:index
   ```

   Each step is resumable / re-runnable on its own:
   - `npm run db:download` — fetches the newest month from the Casa dos Dados mirror
     (CDN copy of the official RFB files; resumes partial downloads)
   - `npm run db:load` — streams the zips into Postgres via COPY (no unzip to disk)
   - `npm run db:index` — builds the denormalized `leads` table (ATIVA companies only)
     and its trigram/btree indexes, then drops the raw tables
   - `npm run db:embed` — (optional, for "Sugerir com IA") embeds the 1,359 CNAE
     descriptions with a local Ollama model; requires `ollama pull bge-m3` first

4. Run the app:

   ```bash
   npm run dev
   ```

## How filtering works

- **Palavras-chave**: matched accent-insensitively against `razão social + nome fantasia`
  (`SEGURANÇA` ≡ `SEGURANCA`). Any keyword may match.
- **CNAE**: matches the primary *or* secondary CNAE codes.
- **Confiança**: name match → **ALTA**, secondary-CNAE match → **MEDIA**,
  primary-CNAE only → **BAIXA** (name is the strongest signal).
- **Confiança** can also be filtered (Alta/Média/Baixa checkboxes) — applies only when
  keywords or CNAEs are set.
- Accountant/intermediary emails are excluded by default, two ways: keyword blocklist
  (`contab`, `contad`, `maismei`) plus a statistical flag computed at build time —
  the same address on ≥5 distinct companies, or the same private domain on ≥50,
  is an accountant/platform inbox (`email_compartilhado`), not the company's.
- **Site próprio**: when the email is on a corporate domain (not freemail, not an
  intermediary), that domain is stored in `dominio` and shown as a clickable Site
  column; "Somente com site próprio" filters on it.
- **Abertas a partir de / até**: filters on `data_inicio_atividade` (company opening date).
- Only `situacao_cadastral = 02` (ATIVA) companies are kept in the base.

## Sugerir com IA (semantic search, local Ollama)

Keyword/CNAE filters only find exact words. The **"Sugerir com IA"** button adds meaning-based
suggestions, fully local (no data leaves the machine):

- **CNAE suggestions** — your niche text is embedded with `bge-m3` and compared (cosine
  similarity) against pre-embedded descriptions of all 1,359 CNAEs, so "segurança do
  trabalho" surfaces activities like *perícia técnica relacionada à segurança do trabalho*
  even without shared words. Near-instant.
- **Keyword suggestions** — the local chat model (`qwen3.5:9b` by default) proposes niche
  jargon that appears in company names (PPRA, PCMSO, CIPA, EPI…). Takes a few seconds.

Both appear as clickable chips; nothing is added to the filter until you click. Setup:
install [Ollama](https://ollama.com), `ollama pull bge-m3`, then `npm run db:embed` once.
Override models with `EMBED_MODEL` / `CHAT_MODEL` env vars.

## Monthly refresh

The RFB publishes a new dataset every month. Click **"Atualizar base"** in the app header —
it checks the mirror, and if a newer month exists runs the whole pipeline in the background
(download → load → rebuild). The UI shows progress and the search keeps working meanwhile.
CLI alternative: `npm run db:schema && npm run pipeline`.

On every refresh the rebuild diffs against the previous snapshot:

- companies that didn't exist before get `nova = true` — filter them with
  **"Somente novas na última atualização"** (green *nova* badge in the table);
- companies that disappeared (closed / no longer ATIVA) are archived into the
  `fechadas` table with the month they vanished — download them via the
  *"N fechadas (CSV)"* link in the header (`/api/export-fechadas`).

Both are empty until the first refresh, since there's only one snapshot to compare.

## Notes

- Data source: mirror at `dados-abertos-rf-cnpj.casadosdados.com.br` (the official
  Nextcloud share at `arquivos.receitafederal.gov.br` rotates share tokens and blocks
  non-browser clients). Override the month with `CNPJ_MONTH=YYYY-MM-DD`.
- Connection defaults: unix socket `/var/run/postgresql`, database `cnpj`.
  Override with `DATABASE_URL` or `PGHOST`/`PGDATABASE`.
- LGPD: emails/phones/partner names are personal data — keep outreach B2B-relevant,
  offer opt-out, don't resell lists.
