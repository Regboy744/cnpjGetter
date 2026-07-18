// Creates the database (if missing), extensions and raw tables.
import { connect, log } from './lib/db.mjs'

const DB = process.env.PGDATABASE || 'cnpj'

// create database if it doesn't exist
{
  const admin = await connect('postgres')
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB])
  if (!rowCount) {
    log(`creating database ${DB}`)
    await admin.query(`CREATE DATABASE ${DB}`)
  }
  await admin.end()
}

const db = await connect(DB)

await db.query(`
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- immutable wrapper so unaccent can be used in indexes / generated expressions
CREATE OR REPLACE FUNCTION f_norm(text) RETURNS text AS
$$ SELECT upper(public.unaccent('public.unaccent'::regdictionary, $1)) $$
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT;

-- raw tables mirror the official file layouts (all text, no header in files).
-- UNLOGGED: they are scratch space, rebuilt by re-running the pipeline.
DROP TABLE IF EXISTS empresas CASCADE;
CREATE UNLOGGED TABLE empresas (
  cnpj_basico text, razao_social text, natureza_juridica text,
  qualificacao_responsavel text, capital_social text, porte text, ente_federativo text
);

DROP TABLE IF EXISTS estabelecimentos CASCADE;
CREATE UNLOGGED TABLE estabelecimentos (
  cnpj_basico text, cnpj_ordem text, cnpj_dv text, matriz_filial text,
  nome_fantasia text, situacao_cadastral text, data_situacao_cadastral text,
  motivo_situacao_cadastral text, nome_cidade_exterior text, pais text,
  data_inicio_atividade text, cnae_fiscal text, cnae_fiscal_secundaria text,
  tipo_logradouro text, logradouro text, numero text, complemento text,
  bairro text, cep text, uf text, municipio text,
  ddd1 text, telefone1 text, ddd2 text, telefone2 text, ddd_fax text, fax text,
  correio_eletronico text, situacao_especial text, data_situacao_especial text
);

DROP TABLE IF EXISTS socios CASCADE;
CREATE UNLOGGED TABLE socios (
  cnpj_basico text, identificador_socio text, nome_socio text, cnpj_cpf_socio text,
  qualificacao_socio text, data_entrada text, pais text, representante_legal text,
  nome_representante text, qualificacao_representante text, faixa_etaria text
);

DROP TABLE IF EXISTS cnaes CASCADE;
CREATE TABLE cnaes (codigo text, descricao text);

DROP TABLE IF EXISTS municipios CASCADE;
CREATE TABLE municipios (codigo text, descricao text);

DROP TABLE IF EXISTS naturezas CASCADE;
CREATE TABLE naturezas (codigo text, descricao text);
`)

log('schema ready in database', DB)
await db.end()
