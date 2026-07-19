// Builds the denormalized, query-optimized "leads" table from the raw tables,
// then indexes it. Keeps only ATIVA (situacao 02) companies — dead companies
// are useless as leads and dropping them makes every query ~3x faster.
//
// If a previous leads table exists, this also computes the month-over-month
// diff: rows that didn't exist before get nova=true, and rows that vanished
// (company closed / suspended) are archived into the "fechadas" table.
// The new table is built as leads_new and swapped in at the end, so the app
// keeps working during the rebuild.
import fs from 'node:fs'
import path from 'node:path'
import { connect, log } from './lib/db.mjs'

const monthFile = path.join(import.meta.dirname, '..', 'data', 'CURRENT_MONTH')
const month = fs.existsSync(monthFile) ? fs.readFileSync(monthFile, 'utf8').trim() : 'desconhecido'

const db = await connect()
await db.query(`SET maintenance_work_mem = '1GB'`)
await db.query(`SET work_mem = '256MB'`)

log('building leads table (single pass over ~60M rows, takes a while)...')
await db.query(`DROP TABLE IF EXISTS leads_new`)
await db.query(`
CREATE TABLE leads_new AS
SELECT
  est.cnpj_basico || est.cnpj_ordem || est.cnpj_dv                       AS cnpj,
  est.cnpj_basico,
  emp.razao_social,
  nullif(est.nome_fantasia, '')                                          AS nome_fantasia,
  f_norm(coalesce(emp.razao_social, '') || ' ' || coalesce(est.nome_fantasia, '')) AS nome_norm,
  est.matriz_filial,
  est.data_inicio_atividade,
  est.cnae_fiscal,
  nullif(est.cnae_fiscal_secundaria, '')                                 AS cnae_fiscal_secundaria,
  cn.descricao                                                           AS cnae_descricao,
  est.uf,
  mun.descricao                                                          AS municipio,
  est.cep,
  nullif(trim(est.ddd1 || ' ' || est.telefone1), '')                     AS telefone1,
  nullif(trim(est.ddd2 || ' ' || est.telefone2), '')                     AS telefone2,
  -- mobile: modern 9-digit (9XXXXXXXX) or legacy 8-digit starting 6-9
  (est.telefone1 ~ '^9[0-9]{8}$' OR est.telefone1 ~ '^[6-9][0-9]{7}$')   AS celular,
  nullif(lower(trim(est.correio_eletronico)), '')                        AS email,
  -- precomputed so the default "somente com e-mail" filter never runs LIKE per row
  coalesce(nullif(lower(trim(est.correio_eletronico)), '') LIKE '%@%.%', false) AS has_email,
  false                                                                  AS email_compartilhado,
  NULL::text                                                             AS dominio,
  emp.porte,
  emp.capital_social,
  nat.descricao                                                          AS natureza,
  false                                                                  AS nova
FROM estabelecimentos est
LEFT JOIN empresas   emp ON emp.cnpj_basico = est.cnpj_basico
LEFT JOIN cnaes      cn  ON cn.codigo = est.cnae_fiscal
LEFT JOIN municipios mun ON mun.codigo = est.municipio
LEFT JOIN naturezas  nat ON nat.codigo = emp.natureza_juridica
WHERE est.situacao_cadastral = '02'
-- physical order = display order: index walks become sequential I/O
ORDER BY emp.razao_social, est.cnpj_basico || est.cnpj_ordem || est.cnpj_dv
`)

// the source files occasionally carry duplicate establishment rows;
// drop them so the unique cnpj index (needed for fast paging) can build
const dedup = await db.query(`
  DELETE FROM leads_new a USING leads_new b
  WHERE a.cnpj = b.cnpj AND a.ctid > b.ctid`)
if (dedup.rowCount) log(`removed ${dedup.rowCount} duplicate rows`)

const { rows: [{ n }] } = await db.query(`SELECT count(*)::bigint AS n FROM leads_new`)
log(`leads: ${Number(n).toLocaleString('en-US')} active companies`)

// Flag intermediary emails (accountants / MEI platforms): the same inbox on
// many unrelated companies is not the company's own contact. Two rules:
// exact address on >=5 distinct cnpj_basico, or a private (non-freemail)
// domain on >=50. The "excluir contabilidade" filter relies on this flag.
log('flagging shared/intermediary emails...')
const FREEMAIL = `('gmail.com','googlemail.com','hotmail.com','hotmail.com.br',
  'outlook.com','outlook.com.br','live.com','msn.com','yahoo.com.br','yahoo.com','ymail.com',
  'icloud.com','me.com','terra.com.br','uol.com.br','bol.com.br','ig.com.br','globo.com',
  'globomail.com','oi.com.br','r7.com','aol.com','zipmail.com.br')`
const sh1 = await db.query(`
  UPDATE leads_new l SET email_compartilhado = true
  FROM (SELECT email FROM leads_new WHERE has_email
        GROUP BY email HAVING count(DISTINCT cnpj_basico) >= 5) s
  WHERE l.email = s.email AND NOT l.email_compartilhado`)
const sh2 = await db.query(`
  UPDATE leads_new l SET email_compartilhado = true
  FROM (SELECT split_part(email,'@',2) AS d FROM leads_new WHERE has_email
        AND split_part(email,'@',2) NOT IN ${FREEMAIL}
        GROUP BY 1 HAVING count(DISTINCT cnpj_basico) >= 50) s
  WHERE split_part(l.email,'@',2) = s.d AND NOT l.email_compartilhado`)
log(`shared emails flagged: ${(sh1.rowCount + sh2.rowCount).toLocaleString('en-US')} rows`)

// own corporate domain = the email's domain when it's neither freemail nor an
// intermediary; doubles as the company's likely website
const dom = await db.query(`
  UPDATE leads_new SET dominio = split_part(email,'@',2)
  WHERE has_email AND NOT email_compartilhado
    AND split_part(email,'@',2) NOT IN ${FREEMAIL}
    AND split_part(email,'@',2) LIKE '%.%'`)
log(`own domains (likely websites): ${dom.rowCount.toLocaleString('en-US')} rows`)

// ---- month-over-month diff (novas / fechadas) ----
const { rows: [{ prev }] } = await db.query(`SELECT to_regclass('leads') IS NOT NULL AS prev`)
if (prev) {
  log('diffing against previous snapshot (novas / fechadas)...')
  const upd = await db.query(`
    UPDATE leads_new n SET nova = true
    WHERE NOT EXISTS (SELECT 1 FROM leads o WHERE o.cnpj = n.cnpj)`)
  log(`novas: ${upd.rowCount.toLocaleString('en-US')} companies not present last month`)

  await db.query(`
    CREATE TABLE IF NOT EXISTS fechadas (
      cnpj text, razao_social text, nome_fantasia text, uf text, municipio text,
      cnae_fiscal text, cnae_descricao text, telefone1 text, telefone2 text,
      email text, data_inicio_atividade text, fechada_em text
    )`)
  const closed = await db.query(`
    INSERT INTO fechadas
    SELECT o.cnpj, o.razao_social, o.nome_fantasia, o.uf, o.municipio,
           o.cnae_fiscal, o.cnae_descricao, o.telefone1, o.telefone2,
           o.email, o.data_inicio_atividade, $1
    FROM leads o
    WHERE NOT EXISTS (SELECT 1 FROM leads_new n WHERE n.cnpj = o.cnpj)`, [month])
  log(`fechadas: ${closed.rowCount.toLocaleString('en-US')} companies archived (no longer active)`)
} else {
  log('no previous leads table — first load, skipping diff')
}

log('swapping in the new table...')
await db.query('BEGIN')
await db.query(`DROP TABLE IF EXISTS leads`)
await db.query(`ALTER TABLE leads_new RENAME TO leads`)
await db.query('COMMIT')

if (process.env.KEEP_RAW === '1') {
  log('KEEP_RAW=1 — keeping raw tables (pending data will be appended later)')
} else {
  log('dropping raw estabelecimentos/empresas to free space (socios kept)...')
  await db.query(`DROP TABLE IF EXISTS estabelecimentos`)
  await db.query(`DROP TABLE IF EXISTS empresas`)
}

const INDEXES = [
  `CREATE INDEX IF NOT EXISTS leads_nome_trgm ON leads USING gin (nome_norm gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS leads_cnae_sec_trgm ON leads USING gin (cnae_fiscal_secundaria gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS leads_uf ON leads (uf)`,
  `CREATE INDEX IF NOT EXISTS leads_cnae ON leads (cnae_fiscal)`,
  `CREATE INDEX IF NOT EXISTS leads_municipio ON leads (municipio)`,
  `CREATE INDEX IF NOT EXISTS leads_municipio_trgm ON leads USING gin (f_norm(municipio) gin_trgm_ops)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS leads_cnpj ON leads (cnpj)`,
  `CREATE INDEX IF NOT EXISTS leads_razao ON leads (razao_social, cnpj)`,
  `CREATE INDEX IF NOT EXISTS leads_razao_email ON leads (razao_social, cnpj) WHERE has_email`,
  `CREATE INDEX IF NOT EXISTS leads_razao_email_ok ON leads (razao_social, cnpj) WHERE has_email AND NOT email_compartilhado`,
  `CREATE INDEX IF NOT EXISTS leads_razao_site ON leads (razao_social, cnpj) WHERE dominio IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS leads_uf_razao_site ON leads (uf, razao_social, cnpj) WHERE dominio IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS leads_data_inicio ON leads (data_inicio_atividade)`,
  `CREATE INDEX IF NOT EXISTS leads_nova ON leads (nova) WHERE nova`,
  `CREATE INDEX IF NOT EXISTS socios_cnpj ON socios (cnpj_basico)`,
]
for (const sql of INDEXES) {
  log(sql.match(/leads_\w+|socios_\w+/)[0], '...')
  await db.query(sql)
}

log('analyzing...')
await db.query(`VACUUM ANALYZE leads`)

log('done — the app is ready to query')
await db.end()
