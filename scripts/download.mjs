// Downloads the latest monthly Receita Federal CNPJ open-data files.
// Primary source: Casa dos Dados mirror (Cloudflare CDN, supports ranges/resume).
// The RFB origin (arquivos.receitafederal.gov.br Nextcloud share) changes tokens
// and rejects non-browser clients, so the mirror is the reliable path.
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Writable } from 'node:stream'
import { log } from './lib/db.mjs'

const MIRROR = 'https://dados-abertos-rf-cnpj.casadosdados.com.br/arquivos/'
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'
const DATA_DIR = path.join(import.meta.dirname, '..', 'data')

const FILES = [
  'Cnaes.zip', 'Municipios.zip', 'Naturezas.zip',
  ...Array.from({ length: 10 }, (_, i) => `Empresas${i}.zip`),
  ...Array.from({ length: 10 }, (_, i) => `Estabelecimentos${i}.zip`),
  ...Array.from({ length: 10 }, (_, i) => `Socios${i}.zip`),
]

async function newestFolder() {
  const res = await fetch(MIRROR, { headers: { 'User-Agent': UA } })
  if (!res.ok) throw new Error(`listing failed: HTTP ${res.status}`)
  const html = await res.text()
  const folders = [...html.matchAll(/href="(\d{4}-\d{2}-\d{2})\/"/g)].map(m => m[1]).sort()
  if (!folders.length) throw new Error('no month folders found on mirror')
  return folders[folders.length - 1]
}

async function download(url, dest) {
  const existing = fs.existsSync(dest) ? fs.statSync(dest).size : 0
  const head = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA } })
  if (!head.ok) throw new Error(`HEAD ${url}: HTTP ${head.status}`)
  const total = Number(head.headers.get('content-length') || 0)
  if (total && existing === total) {
    log('skip (complete):', path.basename(dest))
    return
  }
  const headers = { 'User-Agent': UA }
  if (existing && total) headers.Range = `bytes=${existing}-`
  const res = await fetch(url, { headers })
  if (!res.ok || (existing && res.status !== 206)) {
    // server ignored the range: restart from zero
    if (existing) fs.truncateSync(dest, 0)
    if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`)
  }
  const out = fs.createWriteStream(dest, { flags: res.status === 206 ? 'a' : 'w' })
  let done = res.status === 206 ? existing : 0
  let lastPct = -10
  const meter = new Writable({
    write(chunk, _enc, cb) {
      done += chunk.length
      const pct = total ? Math.floor((done / total) * 100) : 0
      if (pct >= lastPct + 10) {
        lastPct = pct
        log(`${path.basename(dest)}: ${pct}% (${(done / 1e6).toFixed(0)} MB)`)
      }
      out.write(chunk, cb)
    },
    final(cb) { out.end(cb) },
  })
  await pipeline(res.body, meter)
  log('done:', path.basename(dest))
}

const month = process.env.CNPJ_MONTH || await newestFolder()
const dir = path.join(DATA_DIR, 'zips', month)
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(DATA_DIR, 'CURRENT_MONTH'), month)
log(`downloading dataset ${month} -> ${dir}`)

// 3 downloads in parallel, with per-file retry
const queue = [...FILES]
let failed = 0
async function worker() {
  while (queue.length) {
    const file = queue.shift()
    const url = `${MIRROR}${month}/${file}`
    const dest = path.join(dir, file)
    for (let attempt = 1; ; attempt++) {
      try {
        await download(url, dest)
        break
      } catch (err) {
        if (attempt >= 5) { failed++; log(`FAILED ${file}: ${err.message}`); break }
        log(`retry ${attempt}/5 ${file}: ${err.message}`)
        await new Promise(r => setTimeout(r, 3000 * attempt))
      }
    }
  }
}
await Promise.all([worker(), worker(), worker()])
if (failed) {
  log(`${failed} file(s) failed — re-run "npm run db:download" to resume`)
  process.exit(1)
}
log('all files downloaded')
