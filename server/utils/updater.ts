// One-click base update: checks the mirror for a newer monthly dataset and
// runs the pipeline (download -> load -> index) as child processes, streaming
// their logs into memory so the UI can poll progress.
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const MIRROR = 'https://dados-abertos-rf-cnpj.casadosdados.com.br/arquivos/'
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

interface UpdaterState {
  running: boolean
  phase: 'download' | 'load' | 'index' | 'embed' | null
  targetMonth: string | null
  startedAt: string | null
  finishedAt: string | null
  error: string | null
  log: string[]
  child: ChildProcess | null
}

// survives Nitro HMR reloads in dev
const state: UpdaterState = ((globalThis as unknown as { __cnpjUpdater?: UpdaterState }).__cnpjUpdater ??= {
  running: false, phase: null, targetMonth: null,
  startedAt: null, finishedAt: null, error: null, log: [], child: null,
})

export function updaterStatus() {
  const { running, phase, targetMonth, startedAt, finishedAt, error } = state
  return { running, phase, targetMonth, startedAt, finishedAt, error, log: state.log.slice(-25) }
}

export function currentMonth(): string | null {
  try {
    return fs.readFileSync(path.join(process.cwd(), 'data', 'CURRENT_MONTH'), 'utf8').trim()
  } catch {
    return null
  }
}

export async function newestMonth(): Promise<string> {
  const res = await fetch(MIRROR, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`espelho respondeu HTTP ${res.status}`)
  const html = await res.text()
  const folders = [...html.matchAll(/href="(\d{4}-\d{2}-\d{2})\/"/g)].map(m => m[1]).sort()
  if (!folders.length) throw new Error('nenhuma pasta mensal encontrada no espelho')
  return folders[folders.length - 1]!
}

function pushLog(chunk: string) {
  for (const line of chunk.split('\n')) {
    const l = line.trim()
    if (l) state.log.push(l)
  }
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300)
}

function runStep(script: string, phase: UpdaterState['phase'], env: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    state.phase = phase
    pushLog(`--- ${phase}: node scripts/${script} ---`)
    const child = spawn(process.execPath, [path.join(process.cwd(), 'scripts', script)], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    state.child = child
    child.stdout.on('data', d => pushLog(String(d)))
    child.stderr.on('data', d => pushLog(String(d)))
    child.on('error', reject)
    child.on('close', (code) => {
      state.child = null
      if (code === 0) resolve()
      else reject(new Error(`scripts/${script} saiu com código ${code}`))
    })
  })
}

export function startUpdate(month: string): boolean {
  if (state.running) return false
  state.running = true
  state.phase = null
  state.targetMonth = month
  state.startedAt = new Date().toISOString()
  state.finishedAt = null
  state.error = null
  state.log = []

  ;(async () => {
    try {
      await runStep('download.mjs', 'download', { CNPJ_MONTH: month })
      await runStep('load.mjs', 'load', { CNPJ_MONTH: month })
      await runStep('index.mjs', 'index')
      clearLeadsCache()
      try {
        await runStep('embed-cnaes.mjs', 'embed')
      } catch (err) {
        pushLog(`AVISO: embeddings CNAE não atualizados (${(err as Error).message})`)
      }
      pushLog('--- atualização concluída ---')
    } catch (err) {
      state.error = (err as Error).message
      pushLog(`ERRO: ${state.error}`)
    } finally {
      state.running = false
      state.phase = null
      state.finishedAt = new Date().toISOString()
    }
  })()

  return true
}
