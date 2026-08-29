<script setup lang="ts">
import { Columns3, Download, Loader2, RefreshCw, Search, Smartphone, Sparkles, X, ChevronDown, Moon, Sun, SearchX, Database } from '@lucide/vue'
import { useColorMode } from '@vueuse/core'

useHead({ title: 'CNPJ Leads' })

const colorMode = useColorMode()
const advancedFiltersOpen = ref(false)

const UFS = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO']
const PORTES = [
  { value: '01', label: 'ME' },
  { value: '03', label: 'EPP' },
  { value: '05', label: 'Demais' },
]

interface Cnae { codigo: string, descricao: string }
interface Lead {
  cnpj: string, razao_social: string | null, nome_fantasia: string | null,
  cnae_fiscal: string, cnae_descricao: string | null, uf: string, municipio: string | null,
  telefone1: string | null, telefone2: string | null, celular: boolean,
  email: string | null, dominio: string | null, porte: string | null, confianca: string | null,
  data_inicio_atividade: string | null, nova: boolean
}

const filters = reactive({
  q: '',
  neg: '',
  cnaes: [] as Cnae[],
  uf: 'all',
  city: '',
  porte: { '01': true, '03': true, '05': true } as Record<string, boolean>,
  email: true,
  noacc: true,
  matriz: false,
  cel: false,
  de: '',
  ate: '',
  nova: false,
  site: false,
  confAlta: true,
  confMedia: true,
  confBaixa: true,
})

const meta = ref<{ ready: boolean, count: number, fechadas?: number } | null>(null)
const loading = ref(false)
const searched = ref(false)
const error = ref('')
const result = ref<{ total: number, capped: boolean, counting?: boolean, page: number, per: number, rows: Lead[] } | null>(null)
const page = ref(1)
const per = 25

function clearFilters() {
  filters.q = ''
  filters.neg = ''
  filters.cnaes = []
  filters.uf = 'all'
  filters.city = ''
  filters.porte = { '01': true, '03': true, '05': true }
  filters.email = true
  filters.noacc = true
  filters.matriz = false
  filters.cel = false
  filters.de = ''
  filters.ate = ''
  filters.nova = false
  filters.site = false
  filters.confAlta = true
  filters.confMedia = true
  filters.confBaixa = true
  search(1)
}

function queryParams(): Record<string, string> {
  const p: Record<string, string> = {}
  if (filters.q.trim()) p.q = filters.q
  if (filters.neg.trim()) p.neg = filters.neg
  if (filters.cnaes.length) p.cnae = filters.cnaes.map(c => c.codigo).join(',')
  if (filters.uf !== 'all') p.uf = filters.uf
  if (filters.city.trim()) p.city = filters.city
  const porte = PORTES.filter(pt => filters.porte[pt.value]).map(pt => pt.value)
  if (porte.length && porte.length < PORTES.length) p.porte = porte.join(',')
  p.email = filters.email ? '1' : '0'
  p.noacc = filters.noacc ? '1' : '0'
  if (filters.matriz) p.matriz = '1'
  if (filters.cel) p.cel = '1'
  if (filters.de) p.de = filters.de
  if (filters.ate) p.ate = filters.ate
  if (filters.nova) p.nova = '1'
  if (filters.site) p.site = '1'
  const conf = [filters.confAlta && 'ALTA', filters.confMedia && 'MEDIA', filters.confBaixa && 'BAIXA'].filter(Boolean)
  if (conf.length && conf.length < 3) p.conf = conf.join(',')
  return p
}

async function search(toPage = 1) {
  loading.value = true
  error.value = ''
  page.value = toPage
  try {
    result.value = await $fetch('/api/leads', { params: { ...queryParams(), page: toPage, per } })
    searched.value = true
    if (result.value?.counting) pollCount()
    else clearInterval(countTimer)
  } catch (e: unknown) {
    error.value = (e as { data?: { message?: string } })?.data?.message || String(e)
  } finally {
    loading.value = false
  }
}

// While the server counts the exact total in the background (searches over
// 100k), poll the cache-only /api/count until the real number lands.
let countTimer: ReturnType<typeof setInterval> | undefined
function pollCount() {
  clearInterval(countTimer)
  countTimer = setInterval(async () => {
    try {
      const c = await $fetch<{ known: boolean, total?: number, capped?: boolean, counting?: boolean }>('/api/count', { params: queryParams() })
      if (!c.known) { clearInterval(countTimer); return }
      if (result.value) {
        result.value.total = c.total!
        result.value.capped = !!c.capped
        result.value.counting = c.counting
      }
      if (!c.counting) clearInterval(countTimer)
    } catch {
      clearInterval(countTimer)
    }
  }, 2500)
}

function exportCsv() {
  const qs = new URLSearchParams(queryParams()).toString()
  window.open(`/api/export?${qs}`, '_blank')
}

// ---- one-click base update ----
interface UpdStatus {
  running: boolean, phase: string | null, targetMonth: string | null,
  startedAt: string | null, finishedAt: string | null, error: string | null, log: string[]
}
interface UpdInfo { current: string | null, newest?: string, updateAvailable?: boolean, checkError?: string, status: UpdStatus }
const upd = ref<UpdInfo | null>(null)
const updMsg = ref('')
const updChecking = ref(false)
let updTimer: ReturnType<typeof setInterval> | undefined
const PHASE_LABEL: Record<string, string> = { download: 'baixando arquivos', load: 'carregando no banco', index: 'reconstruindo a tabela de leads', embed: 'atualizando embeddings de IA' }

async function refreshUpd(check = false) {
  upd.value = await $fetch<UpdInfo>('/api/update', { params: check ? { check: '1' } : {} })
}

function pollUpdate() {
  clearInterval(updTimer)
  updTimer = setInterval(async () => {
    await refreshUpd()
    if (!upd.value?.status.running) {
      clearInterval(updTimer)
      if (!upd.value?.status.error) {
        updMsg.value = 'Atualização concluída!'
        meta.value = await $fetch('/api/meta')
        search(1)
      }
    }
  }, 5000)
}

async function startUpdate() {
  updChecking.value = true
  updMsg.value = ''
  try {
    await refreshUpd(true)
    if (upd.value?.checkError) {
      updMsg.value = `Não consegui consultar o espelho: ${upd.value.checkError}`
      return
    }
    if (!upd.value?.updateAvailable) {
      updMsg.value = `A base já está na versão mais recente (${upd.value?.current}).`
      return
    }
    if (!confirm(`Nova versão disponível: ${upd.value.newest} (atual: ${upd.value.current}).\n\nBaixar ≈ 6 GB e recarregar tudo? Pode levar horas; a busca continua funcionando enquanto isso.`)) return
    const r = await $fetch<{ started: boolean }>('/api/update', { method: 'POST' })
    if (r.started) {
      await refreshUpd()
      pollUpdate()
    }
  } catch (e: unknown) {
    updMsg.value = String((e as { data?: { message?: string } })?.data?.message || e)
  } finally {
    updChecking.value = false
  }
}

// ---- CNAE autocomplete ----
const cnaeSearch = ref('')
const cnaeSuggestions = ref<Cnae[]>([])
const cnaeOpen = ref(false)
let cnaeTimer: ReturnType<typeof setTimeout> | undefined
watch(cnaeSearch, (v) => {
  clearTimeout(cnaeTimer)
  if (!v.trim()) { cnaeSuggestions.value = []; cnaeOpen.value = false; return }
  cnaeTimer = setTimeout(async () => {
    cnaeSuggestions.value = await $fetch<Cnae[]>('/api/cnaes', { params: { q: v } })
    cnaeOpen.value = cnaeSuggestions.value.length > 0
  }, 250)
})
function addCnae(c: Cnae) {
  if (!filters.cnaes.some(x => x.codigo === c.codigo)) filters.cnaes.push(c)
  cnaeSearch.value = ''
  cnaeOpen.value = false
}
function removeCnae(codigo: string) {
  filters.cnaes = filters.cnaes.filter(c => c.codigo !== codigo)
}
function closeCnaeSoon() {
  setTimeout(() => { cnaeOpen.value = false }, 150)
}

// ---- AI suggestions (local Ollama: embeddings rank CNAEs, LLM suggests keywords) ----
const ai = reactive({
  open: false,
  q: '',
  cnaes: [] as (Cnae & { score: number, termo?: string })[],
  keywords: [] as string[],
  loadingCnaes: false,
  loadingKw: false,
  error: '',
})
const aiCnaesToShow = computed(() => ai.cnaes.filter(c => !filters.cnaes.some(x => x.codigo === c.codigo)))
function suggestAI() {
  const q = filters.q.trim()
  if (!q) {
    ai.open = true
    ai.error = 'Digite o nicho no campo de palavras-chave primeiro (ex.: segurança do trabalho).'
    return
  }
  ai.open = true
  ai.error = ''
  ai.q = q
  ai.cnaes = []
  ai.keywords = []
  ai.loadingCnaes = true
  ai.loadingKw = true
  $fetch<{ cnaes: (Cnae & { score: number, termo?: string })[] }>('/api/suggest', { params: { q } })
    .then((r) => { ai.cnaes = r.cnaes })
    .catch((e: unknown) => { ai.error = (e as { data?: { message?: string } })?.data?.message || String(e) })
    .finally(() => { ai.loadingCnaes = false })
  $fetch<{ keywords: string[] }>('/api/suggest', { params: { q, kw: '1' } })
    .then((r) => {
      const qNorm = filters.q.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase()
      ai.keywords = r.keywords.filter(k => !qNorm.includes(k))
    })
    .catch(() => { /* embeddings alone are still useful */ })
    .finally(() => { ai.loadingKw = false })
}
function addAiKeyword(k: string) {
  filters.q = filters.q.trim() ? `${filters.q.trim().replace(/,$/, '')}, ${k}` : k
  ai.keywords = ai.keywords.filter(x => x !== k)
}

const kwAi = reactive({
  open: false,
  prompt: '',
  keywords: [] as string[],
  loading: false,
  error: '',
})
function suggestKwAi() {
  const q = kwAi.prompt.trim()
  if (!q) {
    kwAi.error = 'Descreva o que você procura primeiro.'
    return
  }
  kwAi.error = ''
  kwAi.keywords = []
  kwAi.loading = true
  $fetch<{ keywords: string[] }>('/api/suggest', { params: { q, kw: '1' } })
    .then((r) => {
      const qNorm = filters.q.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase()
      kwAi.keywords = r.keywords.filter(k => !qNorm.includes(k))
    })
    .catch((e: unknown) => { kwAi.error = (e as { data?: { message?: string } })?.data?.message || String(e) })
    .finally(() => { kwAi.loading = false })
}
function addKwAiKeyword(k: string) {
  filters.q = filters.q.trim() ? `${filters.q.trim().replace(/,$/, '')}, ${k}` : k
  kwAi.keywords = kwAi.keywords.filter(x => x !== k)
}

// ---- example preset: segurança e saúde do trabalho ----
function presetSST() {
  filters.q = 'SEGURANCA DO TRABALHO, SEG DO TRABALHO, SEGURANCA E MEDICINA, MEDICINA DO TRABALHO, MEDICINA OCUPACIONAL, SAUDE OCUPACIONAL, SEGURANCA OCUPACIONAL, HIGIENE OCUPACIONAL, ENGENHARIA DE SEGURANCA, SESMT, PCMSO, PPRA, INSALUBRIDADE, PERICULOSIDADE'
  filters.neg = 'TERAPIA OCUPACIONAL, TERAPEUTA OCUPACIONAL'
  filters.cnaes = [
    { codigo: '7120100', descricao: 'Testes e análises técnicas' },
    { codigo: '7112000', descricao: 'Serviços de engenharia' },
    { codigo: '8630503', descricao: 'Atividade médica ambulatorial (consultas)' },
    { codigo: '8640202', descricao: 'Laboratórios clínicos' },
  ]
  filters.uf = 'SP'
  filters.email = true
  filters.noacc = true
  search(1)
}

const totalPages = computed(() => result.value ? Math.max(1, Math.ceil(Math.min(result.value.total, 100000) / per)) : 1)

const visiblePages = computed(() => {
  const current = page.value
  const total = totalPages.value
  const start = Math.max(1, current - 5)
  const end = Math.min(total, start + 9)
  const adjustedStart = Math.max(1, end - 9)
  
  const pages = []
  for (let i = adjustedStart; i <= end; i++) {
    pages.push(i)
  }
  return pages
})

// ---- column visibility (persisted in localStorage) ----
const ALL_COLUMNS = [
  { key: 'cnpj', label: 'CNPJ' },
  { key: 'cidade', label: 'Cidade / UF' },
  { key: 'abertura', label: 'Abertura' },
  { key: 'cnae', label: 'CNAE' },
  { key: 'telefone', label: 'Telefone' },
  { key: 'email', label: 'E-mail' },
  { key: 'site', label: 'Site' },
  { key: 'confianca', label: 'Confiança' },
] as const
const hiddenCols = ref<string[]>([])
const colsOpen = ref(false)
const showCol = (k: string) => !hiddenCols.value.includes(k)
function toggleCol(k: string) {
  hiddenCols.value = showCol(k) ? [...hiddenCols.value, k] : hiddenCols.value.filter(c => c !== k)
  localStorage.setItem('cnpj-leads-hidden-cols', JSON.stringify(hiddenCols.value))
}

function fmtCnpj(c: string) {
  return c?.length === 14 ? `${c.slice(0, 2)}.${c.slice(2, 5)}.${c.slice(5, 8)}/${c.slice(8, 12)}-${c.slice(12)}` : c
}
function fmtInt(n: number) {
  return n.toLocaleString('pt-BR')
}
function fmtData(d: string | null) {
  return d && d.length === 8 ? `${d.slice(6)}/${d.slice(4, 6)}/${d.slice(0, 4)}` : '—'
}
const confVariant = (c: string | null) =>
  c === 'ALTA' ? 'default' : c === 'MEDIA' ? 'secondary' : 'outline'

onMounted(async () => {
  try { hiddenCols.value = JSON.parse(localStorage.getItem('cnpj-leads-hidden-cols') || '[]') } catch { /* ignore */ }
  refreshUpd().then(() => { if (upd.value?.status.running) pollUpdate() })
  meta.value = await $fetch('/api/meta')
  if (meta.value?.ready) {
    search(1)
  } else {
    // db still loading — recheck every 10s until it's up
    const timer = setInterval(async () => {
      meta.value = await $fetch('/api/meta')
      if (meta.value?.ready) { clearInterval(timer); search(1) }
    }, 10000)
  }
})
</script>

<template>
  <div class="min-h-screen bg-background">
    <header class="border-b">
      <div class="flex w-full items-center justify-between px-8 py-4">
        <div>
          <h1 class="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Database class="size-5 text-primary" />
            CNPJ Leads
          </h1>
          <p class="text-sm text-muted-foreground">Dados abertos da Receita Federal — empresas ativas com contato</p>
        </div>
        <div class="flex items-center gap-4">
          <div v-if="meta?.ready" class="text-right text-sm text-muted-foreground">
            <div><span class="font-medium text-foreground">{{ fmtInt(meta.count) }}</span> empresas ativas na base</div>
            <div class="text-xs">
              <span v-if="upd?.current">dados de {{ upd.current }}</span>
              <template v-if="meta.fechadas">
                · <a href="/api/export-fechadas" class="underline-offset-2 hover:underline">{{ fmtInt(meta.fechadas) }} fechadas (CSV)</a>
              </template>
            </div>
          </div>
          <Button variant="outline" size="sm" :disabled="upd?.status?.running || updChecking" @click="startUpdate">
            <Loader2 v-if="upd?.status?.running || updChecking" class="mr-1.5 size-4 animate-spin" />
            <RefreshCw v-else class="mr-1.5 size-4" />
            {{ upd?.status?.running ? 'Atualizando…' : 'Atualizar base' }}
          </Button>
          <Button variant="ghost" size="icon" @click="colorMode = colorMode === 'dark' ? 'light' : 'dark'" title="Alternar tema">
            <Sun v-if="colorMode === 'dark'" class="size-4" />
            <Moon v-else class="size-4" />
          </Button>
        </div>
      </div>
    </header>

    <main class="w-full space-y-6 px-8 py-6">
      <!-- Update progress / result banner -->
      <Card v-if="upd?.status?.running || upd?.status?.error || updMsg" :class="upd?.status?.error ? 'border-destructive/50' : 'border-blue-300 bg-blue-50/50 dark:border-blue-800 dark:bg-blue-950/30'">
        <CardHeader class="py-4">
          <CardTitle class="flex items-center gap-2 text-base">
            <Loader2 v-if="upd?.status?.running" class="size-4 animate-spin" />
            <template v-if="upd?.status?.running">
              Atualizando a base para {{ upd.status.targetMonth }} — {{ PHASE_LABEL[upd.status.phase || ''] || 'preparando' }}
            </template>
            <template v-else-if="upd?.status?.error">Falha na atualização</template>
            <template v-else>{{ updMsg }}</template>
          </CardTitle>
          <CardDescription v-if="upd?.status?.running" class="text-xs">
            O download completo (~6 GB) pode levar horas; você pode continuar buscando normalmente.
            <span v-if="upd.status.log.length" class="mt-1 block font-mono">{{ upd.status.log[upd.status.log.length - 1] }}</span>
          </CardDescription>
          <CardDescription v-else-if="upd?.status?.error" class="text-xs text-destructive">
            {{ upd.status.error }} — clique em "Atualizar base" para retomar (o download continua de onde parou).
          </CardDescription>
        </CardHeader>
      </Card>

      <!-- DB not ready banner -->
      <Card v-if="meta && !meta.ready" class="border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950">
        <CardHeader>
          <CardTitle class="text-base">Base de dados vazia</CardTitle>
          <CardDescription class="text-sm">
            Rode o pipeline para baixar e carregar os dados da Receita Federal:
            <code class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">npm run pipeline</code>
            (download ≈ 6&nbsp;GB + carga; leva algumas horas na primeira vez).
          </CardDescription>
        </CardHeader>
      </Card>

      <!-- Filters -->
      <Card>
        <CardHeader class="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle class="text-base">Filtros</CardTitle>
            <CardDescription>Combine palavras-chave no nome, códigos CNAE e região</CardDescription>
          </div>
          <Button variant="ghost" size="sm" class="text-muted-foreground" @click="presetSST">
            <Sparkles class="mr-1.5 size-4" /> Exemplo: Segurança do Trabalho
          </Button>
        </CardHeader>
        <CardContent class="space-y-4">
          <div class="grid gap-4 md:grid-cols-2">
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <Label for="q">Palavras-chave no nome <span class="text-muted-foreground">(separadas por vírgula, qualquer uma)</span></Label>
                <button type="button" @click="kwAi.open = true" class="text-xs flex items-center font-medium text-primary hover:underline">
                  <Sparkles class="size-3 mr-1" /> Gerar palavras-chave com IA
                </button>
              </div>
              <Input id="q" v-model="filters.q" placeholder="ex.: SEGURANCA DO TRABALHO, MEDICINA OCUPACIONAL" @keydown.enter="search(1)" />
            </div>
            <div class="space-y-1.5">
              <Label for="neg">Excluir nomes contendo</Label>
              <Input id="neg" v-model="filters.neg" placeholder="ex.: TERAPIA OCUPACIONAL" @keydown.enter="search(1)" />
            </div>
          </div>

          <!-- KW AI Suggestion Panel -->
          <Dialog v-model:open="kwAi.open">
            <DialogContent class="sm:max-w-[500px]">
              <DialogHeader>
                <DialogTitle class="flex items-center gap-2 text-lg">
                  <Sparkles class="size-5 text-primary" />
                  Gerador de Palavras-chave
                </DialogTitle>
                <DialogDescription>
                  Descreva que tipo de empresa você procura e a IA sugerirá termos comuns encontrados nos nomes dessas empresas.
                </DialogDescription>
              </DialogHeader>

              <div class="flex flex-col gap-3 py-2">
                <div class="flex items-center gap-2">
                  <Input v-model="kwAi.prompt" placeholder="Ex: empresas que fabricam móveis de madeira" @keydown.enter="suggestKwAi" />
                  <Button @click="suggestKwAi" :disabled="kwAi.loading">
                    <Loader2 v-if="kwAi.loading" class="mr-1.5 size-4 animate-spin" />
                    <Sparkles v-else class="mr-1.5 size-4" />
                    Sugerir
                  </Button>
                </div>

                <p v-if="kwAi.error" class="text-sm font-medium text-destructive">{{ kwAi.error }}</p>

                <div v-if="kwAi.keywords.length" class="space-y-3 mt-4">
                  <p class="text-sm font-medium text-foreground">Palavras sugeridas (clique para usar):</p>
                  <div class="flex flex-wrap gap-2">
                    <button
                      v-for="k in kwAi.keywords" :key="k" type="button"
                      class="rounded-md border bg-background px-2.5 py-1.5 text-xs hover:border-primary hover:bg-primary/5 transition-colors"
                      @click="addKwAiKeyword(k)"
                    >{{ k }}</button>
                  </div>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <!-- General AI suggestion panel (CNAEs + Keywords based on current search) -->
          <Dialog v-model:open="ai.open">
            <DialogContent class="sm:max-w-[700px] max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle class="flex items-center gap-2 text-xl">
                  <Sparkles class="size-5 text-primary" />
                  Sugestões da IA
                  <span v-if="ai.q" class="font-normal text-muted-foreground text-sm">para "{{ ai.q }}"</span>
                </DialogTitle>
                <DialogDescription>
                  A IA local compara as 1.359 atividades (CNAEs) da base com sua busca e sugere sinônimos.
                </DialogDescription>
              </DialogHeader>
              
              <div class="space-y-6 py-2">
                <p v-if="ai.error" class="text-sm font-medium text-destructive">{{ ai.error }}</p>
                
                <div v-if="ai.loadingCnaes || aiCnaesToShow.length" class="space-y-3">
                  <div>
                    <h4 class="text-sm font-medium text-foreground">Atividades (CNAE) Relacionadas</h4>
                    <p class="text-xs text-muted-foreground">Clique para adicionar ao seu filtro.</p>
                  </div>
                  <p v-if="ai.loadingCnaes" class="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 class="size-4 animate-spin" /> Avaliando atividades por similaridade semântica (~10s)…
                  </p>
                  <div v-else class="flex flex-wrap gap-2">
                    <TooltipProvider :delay-duration="200" v-for="c in aiCnaesToShow" :key="c.codigo">
                      <Tooltip>
                        <TooltipTrigger as-child>
                          <button
                            type="button"
                            class="inline-flex items-baseline gap-1.5 rounded-md border bg-background px-2.5 py-1.5 text-xs hover:border-primary hover:bg-primary/5 transition-colors"
                            @click="addCnae(c)"
                          >
                            <span class="font-mono text-muted-foreground">{{ c.codigo }}</span>
                            <span class="font-medium">{{ c.descricao }}</span>
                            <span class="text-primary font-semibold">{{ Math.round(c.score * 100) }}%</span>
                          </button>
                        </TooltipTrigger>
                        <TooltipContent v-if="c.termo">parecido com: {{ c.termo }}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                </div>
                
                <div v-if="ai.loadingKw || ai.keywords.length" class="space-y-3">
                  <div>
                    <h4 class="text-sm font-medium text-foreground">Palavras-chave</h4>
                    <p class="text-xs text-muted-foreground">Sinônimos e termos frequentes no nicho — clique para adicionar.</p>
                  </div>
                  <p v-if="ai.loadingKw" class="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 class="size-4 animate-spin" /> Gerando sinônimos com o LLM local…
                  </p>
                  <div v-else class="flex flex-wrap gap-2">
                    <button
                      v-for="k in ai.keywords" :key="k" type="button"
                      class="rounded-md border bg-background px-2.5 py-1.5 text-xs hover:border-primary hover:bg-primary/5 transition-colors"
                      @click="addAiKeyword(k)"
                    >{{ k }}</button>
                  </div>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          <div class="space-y-1.5">
            <Label for="cnae">CNAE <span class="text-muted-foreground">(atividade — busque por código ou descrição)</span></Label>
            <div class="relative">
              <Input id="cnae" v-model="cnaeSearch" placeholder="ex.: 7120100 ou 'engenharia'" autocomplete="off" @focus="cnaeOpen = cnaeSuggestions.length > 0" @blur="closeCnaeSoon" />
              <div v-if="cnaeOpen" class="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border bg-popover text-popover-foreground shadow-md">
                <button
                  v-for="c in cnaeSuggestions" :key="c.codigo" type="button"
                  class="flex w-full items-baseline gap-2 px-3 py-2 text-left text-sm hover:bg-accent"
                  @mousedown.prevent="addCnae(c)"
                >
                  <span class="font-mono text-xs text-muted-foreground">{{ c.codigo }}</span>
                  <span>{{ c.descricao }}</span>
                </button>
              </div>
            </div>
            <div v-if="filters.cnaes.length" class="flex flex-wrap gap-1.5 pt-1">
              <Badge v-for="c in filters.cnaes" :key="c.codigo" variant="secondary" class="gap-1 pr-1 font-normal">
                <span class="font-mono">{{ c.codigo }}</span>
                <span class="max-w-52 truncate">{{ c.descricao }}</span>
                <button type="button" class="rounded-sm p-0.5 hover:bg-muted-foreground/20" @click="removeCnae(c.codigo)">
                  <X class="size-3" />
                </button>
              </Badge>
            </div>
          </div>

          <div class="grid gap-4 md:grid-cols-2">
            <div class="space-y-1.5">
              <Label>UF</Label>
              <Select v-model="filters.uf">
                <SelectTrigger class="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas</SelectItem>
                  <SelectItem v-for="u in UFS" :key="u" :value="u">{{ u }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div class="space-y-1.5">
              <Label for="city">Cidade</Label>
              <Input id="city" v-model="filters.city" placeholder="ex.: Campinas" @keydown.enter="search(1)" />
            </div>
          </div>

          <Collapsible v-model:open="advancedFiltersOpen" class="space-y-4 pt-2">
            <CollapsibleTrigger as-child>
              <Button variant="ghost" size="sm" class="flex w-full items-center justify-between p-0 hover:bg-transparent">
                <span class="text-sm font-medium">Filtros Avançados</span>
                <ChevronDown class="size-4 transition-transform" :class="{ 'rotate-180': advancedFiltersOpen }" />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent class="space-y-4">
              <div class="grid gap-4 md:grid-cols-3">
                <div class="space-y-1.5">
                  <Label>Porte</Label>
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-1.5 text-sm">
                    <label v-for="p in PORTES" :key="p.value" class="flex cursor-pointer items-center gap-1.5">
                      <Checkbox v-model="filters.porte[p.value]" /> {{ p.label }}
                    </label>
                  </div>
                </div>
                <div class="space-y-1.5">
                  <Label for="de">Abertas a partir de</Label>
                  <Input id="de" v-model="filters.de" type="date" />
                </div>
                <div class="space-y-1.5">
                  <Label for="ate">Abertas até</Label>
                  <Input id="ate" v-model="filters.ate" type="date" />
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
                <label class="flex cursor-pointer items-center gap-2"><Checkbox v-model="filters.email" /> Somente com e-mail</label>
                <label class="flex cursor-pointer items-center gap-2"><Checkbox v-model="filters.noacc" /> Excluir e-mails de contabilidade</label>
                <label class="flex cursor-pointer items-center gap-2"><Checkbox v-model="filters.matriz" /> Somente matriz</label>
                <label class="flex cursor-pointer items-center gap-2"><Checkbox v-model="filters.cel" /> Somente celular (WhatsApp)</label>
                
                <TooltipProvider :delay-duration="200">
                  <Tooltip>
                    <TooltipTrigger as-child>
                      <label class="flex cursor-pointer items-center gap-2">
                        <Checkbox v-model="filters.nova" /> Somente novas
                      </label>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" class="max-w-[300px]">Empresas que não existiam na versão anterior da base (disponível após a primeira atualização)</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger as-child>
                      <label class="flex cursor-pointer items-center gap-2">
                        <Checkbox v-model="filters.site" /> Somente com site próprio
                      </label>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" class="max-w-[300px]">E-mail em domínio corporativo próprio (não Gmail/Hotmail/etc.) — indica que a empresa provavelmente tem site</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger as-child>
                      <span class="flex items-center gap-3 rounded-md border px-3 py-1.5">
                        <span class="text-muted-foreground">Confiança:</span>
                        <label class="flex cursor-pointer items-center gap-1.5"><Checkbox v-model="filters.confAlta" /> Alta</label>
                        <label class="flex cursor-pointer items-center gap-1.5"><Checkbox v-model="filters.confMedia" /> Média</label>
                        <label class="flex cursor-pointer items-center gap-1.5"><Checkbox v-model="filters.confBaixa" /> Baixa</label>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" class="max-w-[300px]">Alta = nome combina com as palavras-chave. Média/Baixa só existem quando você adiciona CNAEs ao filtro — sem CNAE, tudo é Alta.</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </CollapsibleContent>
          </Collapsible>

          <div class="flex items-center gap-2 border-t pt-4">
            <Button :disabled="loading || !meta?.ready" @click="search(1)">
              <Loader2 v-if="loading" class="mr-1.5 size-4 animate-spin" />
              <Search v-else class="mr-1.5 size-4" />
              Buscar
            </Button>
            <Button variant="outline" :disabled="!result?.rows?.length" @click="exportCsv">
              <Download class="mr-1.5 size-4" /> Exportar CSV
            </Button>
            <Button
              variant="outline" :disabled="ai.loadingCnaes || ai.loadingKw"
              title="Usa a IA local (Ollama) para sugerir CNAEs com significado parecido e sinônimos para o nome"
              @click="suggestAI"
            >
              <Loader2 v-if="ai.loadingCnaes || ai.loadingKw" class="mr-1.5 size-4 animate-spin" />
              <Sparkles v-else class="mr-1.5 size-4" />
              Sugerir com IA
            </Button>
            <p v-if="error" class="text-sm text-destructive">{{ error }}</p>
          </div>
        </CardContent>
      </Card>

      <!-- Results -->
      <Card v-if="searched && result">
        <CardHeader class="flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle class="text-base font-medium">
            {{ result.capped ? '100.000+' : fmtInt(result.total) }} empresas encontradas
            <span v-if="result.counting" class="ml-2 inline-flex items-center gap-1.5 text-sm font-normal text-muted-foreground">
              <Loader2 class="size-3.5 animate-spin" /> contando o total exato…
            </span>
          </CardTitle>
          <div class="flex items-center gap-3">
            <p class="text-sm text-muted-foreground">página {{ page }} de {{ fmtInt(totalPages) }}</p>
            <DropdownMenu>
              <DropdownMenuTrigger as-child>
                <Button variant="outline" size="sm">
                  <Columns3 class="mr-1.5 size-4" /> Colunas
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" class="w-52">
                <DropdownMenuCheckboxItem
                  v-for="c in ALL_COLUMNS" :key="c.key"
                  :checked="showCol(c.key)"
                  @update:checked="toggleCol(c.key)"
                >
                  {{ c.label }}
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </CardHeader>
        <CardContent class="px-0">
          <div class="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead class="w-[26%] pl-6">Empresa</TableHead>
                  <TableHead v-if="showCol('cnpj')" class="whitespace-nowrap">CNPJ</TableHead>
                  <TableHead v-if="showCol('cidade')" class="whitespace-nowrap">Cidade / UF</TableHead>
                  <TableHead v-if="showCol('abertura')" class="whitespace-nowrap">Abertura</TableHead>
                  <TableHead v-if="showCol('cnae')" class="w-[20%]">CNAE</TableHead>
                  <TableHead v-if="showCol('telefone')" class="whitespace-nowrap">Telefone</TableHead>
                  <TableHead v-if="showCol('email')" class="w-[18%]">E-mail</TableHead>
                  <TableHead v-if="showCol('site')" class="whitespace-nowrap">Site</TableHead>
                  <TableHead v-if="showCol('confianca')" class="pr-6 text-right">Confiança</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                <template v-if="loading">
                  <TableRow v-for="i in 5" :key="i">
                    <TableCell class="py-4 pl-6"><Skeleton class="h-6 w-[80%]" /><Skeleton class="mt-2 h-3 w-[40%]" /></TableCell>
                    <TableCell v-if="showCol('cnpj')"><Skeleton class="h-4 w-full" /></TableCell>
                    <TableCell v-if="showCol('cidade')"><Skeleton class="h-4 w-full" /></TableCell>
                    <TableCell v-if="showCol('abertura')"><Skeleton class="h-4 w-full" /></TableCell>
                    <TableCell v-if="showCol('cnae')"><Skeleton class="h-8 w-full" /></TableCell>
                    <TableCell v-if="showCol('telefone')"><Skeleton class="h-4 w-full" /></TableCell>
                    <TableCell v-if="showCol('email')"><Skeleton class="h-4 w-full" /></TableCell>
                    <TableCell v-if="showCol('site')"><Skeleton class="h-4 w-full" /></TableCell>
                    <TableCell v-if="showCol('confianca')" class="pr-6"><Skeleton class="ml-auto h-5 w-16" /></TableCell>
                  </TableRow>
                </template>
                <template v-else-if="result.rows.length">
                  <TableRow v-for="r in result.rows" :key="r.cnpj" class="hover:bg-muted/50 transition-colors">
                    <TableCell class="py-3 pl-6 align-top">
                      <p class="font-medium leading-snug">
                        {{ r.razao_social || '—' }}
                        <Badge v-if="r.nova" class="ml-1.5 bg-emerald-600 text-white hover:bg-emerald-600">nova</Badge>
                      </p>
                      <p v-if="r.nome_fantasia" class="mt-0.5 text-xs leading-snug text-muted-foreground">{{ r.nome_fantasia }}</p>
                    </TableCell>
                    <TableCell v-if="showCol('cnpj')" class="whitespace-nowrap py-3 align-top font-mono text-xs">{{ fmtCnpj(r.cnpj) }}</TableCell>
                    <TableCell v-if="showCol('cidade')" class="whitespace-nowrap py-3 align-top">{{ r.municipio }} <span class="text-muted-foreground">/ {{ r.uf }}</span></TableCell>
                    <TableCell v-if="showCol('abertura')" class="whitespace-nowrap py-3 align-top text-xs">{{ fmtData(r.data_inicio_atividade) }}</TableCell>
                    <TableCell v-if="showCol('cnae')" class="py-3 align-top">
                      <p class="text-xs leading-snug" :title="r.cnae_fiscal">{{ r.cnae_descricao }}</p>
                    </TableCell>
                    <TableCell v-if="showCol('telefone')" class="whitespace-nowrap py-3 align-top text-xs">
                      <span class="inline-flex items-center gap-1">
                        {{ r.telefone1 || '—' }}
                        <Smartphone v-if="r.celular" class="size-3 text-muted-foreground" />
                      </span>
                    </TableCell>
                    <TableCell v-if="showCol('email')" class="py-3 align-top">
                      <a v-if="r.email" :href="`mailto:${r.email}`" class="break-all text-xs underline-offset-2 hover:underline">{{ r.email }}</a>
                      <span v-else class="text-muted-foreground">—</span>
                    </TableCell>
                    <TableCell v-if="showCol('site')" class="whitespace-nowrap py-3 align-top">
                      <a v-if="r.dominio" :href="`https://${r.dominio}`" target="_blank" rel="noopener" class="text-xs underline-offset-2 hover:underline">{{ r.dominio }}</a>
                      <span v-else class="text-muted-foreground">—</span>
                    </TableCell>
                    <TableCell v-if="showCol('confianca')" class="py-3 pr-6 text-right align-top">
                      <Badge v-if="r.confianca" :variant="confVariant(r.confianca)">{{ r.confianca }}</Badge>
                      <span v-else class="text-xs text-muted-foreground">—</span>
                    </TableCell>
                  </TableRow>
                </template>
                <TableRow v-else>
                  <TableCell :colspan="1 + ALL_COLUMNS.filter(c => showCol(c.key)).length" class="py-16 text-center">
                    <div class="flex flex-col items-center justify-center gap-3">
                      <SearchX class="size-10 text-muted-foreground/50" />
                      <div>
                        <p class="text-base font-medium text-foreground">Nenhuma empresa encontrada</p>
                        <p class="text-sm text-muted-foreground">Tente ajustar seus filtros ou remover palavras-chave.</p>
                      </div>
                      <Button variant="outline" size="sm" class="mt-2" @click="clearFilters">Limpar filtros</Button>
                    </div>
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
          <div v-if="totalPages > 1" class="flex items-center justify-center gap-2 border-t px-6 pt-4 overflow-x-auto">
            <Button variant="outline" size="sm" :disabled="page <= 1 || loading" @click="search(1)">Primeiro</Button>
            <Button variant="outline" size="sm" :disabled="page <= 1 || loading" @click="search(page - 1)">Anterior</Button>
            
            <div class="flex items-center gap-1 mx-2">
              <Button 
                v-for="p in visiblePages" :key="p"
                :variant="p === page ? 'default' : 'outline'" 
                size="sm"
                class="w-9 px-0 hidden sm:inline-flex"
                :disabled="loading"
                @click="search(p)"
              >
                {{ p }}
              </Button>
            </div>

            <Button variant="outline" size="sm" :disabled="page >= totalPages || loading" @click="search(page + 1)">Próximo</Button>
            <Button variant="outline" size="sm" :disabled="page >= totalPages || loading" @click="search(totalPages)">Último</Button>
          </div>
        </CardContent>
      </Card>

      <footer class="pb-8 text-center text-xs text-muted-foreground">
        Fonte: Dados Abertos CNPJ — Receita Federal. Uso sujeito à LGPD: mantenha o contato B2B relevante e ofereça opt-out.
      </footer>
    </main>
  </div>
</template>
