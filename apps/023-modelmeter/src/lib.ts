// ModelMeter core — zero LLM calls. All maths is local and deterministic.
//
// Cached-token shapes (never undercount silently):
//  - "subset"     OpenAI-shaped: input_tokens already INCLUDES cached_tokens.
//                 Cost = (input - cached) * inputRate + cached * cachedRate.
//  - "additional" Anthropic-shaped: input_tokens is the fresh/uncached part and
//                 cache_read_input_tokens / cache_creation_input_tokens are
//                 EXTRA tokens on top. Cost = input * inputRate
//                 + cacheRead * cachedRate + cacheCreation * cacheWriteRate
//                 (cacheWriteRate falls back to the input rate when the price
//                 table has no cache-write rate — shown in the UI/README).
// Detection: Anthropic field names => additional. A generic cached_tokens
// larger than input_tokens cannot be a subset => additional (with a warning).
// Otherwise the import option decides ("auto" defaults to subset, the OpenAI
// shape). The chosen mode is stored on every row so repricing stays honest.

export type CachedMode = 'subset' | 'additional'
export type CachedOption = 'auto' | CachedMode
export type Price = {
  model: string; provider: string; input: number; output: number; cached?: number
  cacheWrite?: number; asOf: string; source: string; note?: string
  prior?: { until: string; input: number; output: number; cached?: number; cacheWrite?: number }
}
export type Usage = {
  id: string; date: string; model: string; feature: string
  inputTokens: number; outputTokens: number; cachedTokens: number
  cacheCreationTokens?: number; cachedMode?: CachedMode; calls: number; sample?: boolean
}
export type Settings = {
  cachedMode: CachedOption
  priceProvenance: { source: string; checkedAt: string; count: number } | null
}
export const DEFAULT_SETTINGS: Settings = { cachedMode: 'auto', priceProvenance: null }
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1/models'

export const PRICES: Price[] = [
  { model: 'gpt-5.4-mini', provider: 'OpenAI', input: .75, output: 4.5, cached: .075, asOf: '2026-12-05', source: 'https://goingstellar.ro/research/llm-api-prices-per-million-tokens-december-2026-openai-anthropic-gemini-mistral-xai-deepseek/' },
  { model: 'claude-sonnet-5.6', provider: 'Anthropic', input: 2, output: 10, cached: .1, asOf: '2026-12-28', source: 'https://aicostdesk.com/cost/anthropic-api-cost' },
  { model: 'claude-haiku-5.5', provider: 'Anthropic', input: .1, output: .5, cached: .01, asOf: '2026-12-28', source: 'https://aicostdesk.com/cost/anthropic-api-cost', note: '≤100K prompt; >100K is $0.50/$2.50 — edit if that is your traffic' },
  { model: 'gemini-3.8-flash', provider: 'Google', input: 1.5, output: 7.5, cached: .15, asOf: '2027-01-01', source: 'https://broadrouter.com/tools/gemini-api-cost-calculator/', note: 'Date-aware: usage through 2026-12-31 prices at promo $0.75/$3.75 (cached $0.075); from 2027-01-01 $1.50/$7.50 (cached $0.15)', prior: { until: '2026-12-31', input: .75, output: 3.75, cached: .075 } },
  { model: 'gemini-3.5-flash-lite', provider: 'Google', input: .3, output: 2.5, cached: .03, asOf: '2026-12-31', source: 'https://broadrouter.com/tools/gemini-api-cost-calculator/' },
  { model: 'gemini-2.5-flash-lite', provider: 'Google', input: .1, output: .4, cached: .01, asOf: '2026-12-31', source: 'https://broadrouter.com/tools/gemini-api-cost-calculator/' },
]

export const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_]+/g, '-')
export const findPrice = (m: string, prices: Price[]) => prices.find(p => norm(p.model) === norm(m))
const nonNeg = (n: number) => (isFinite(n) && n > 0 ? n : 0)

export function cost(u: Usage, prices: Price[]): number | null {
  const p = findPrice(u.model, prices)
  if (!p) return null // unknown model stays unknown, never $0
  const r = p.prior && u.date && u.date <= p.prior.until ? p.prior : p
  const input = nonNeg(u.inputTokens), output = nonNeg(u.outputTokens)
  const cachedRaw = nonNeg(u.cachedTokens || 0), creation = nonNeg(u.cacheCreationTokens || 0)
  let fresh: number, cached: number
  if (u.cachedMode === 'additional') { fresh = input; cached = cachedRaw }
  else { cached = Math.min(cachedRaw, input); fresh = input - cached }
  const writeRate = r.cacheWrite ?? r.input
  return (fresh * r.input + cached * (r.cached ?? r.input) + creation * writeRate + output * r.output) / 1e6
}
export const totalTokens = (u: Usage) =>
  nonNeg(u.inputTokens) + nonNeg(u.outputTokens) + nonNeg(u.cacheCreationTokens || 0) +
  (u.cachedMode === 'additional' ? nonNeg(u.cachedTokens || 0) : 0)

// v0.1.0 stored the shipped promo-only Gemini price in localStorage; upgrade that
// exact untouched entry to the date-aware shipped price. A user-edited rate is left alone.
export function migratePrices(prices: Price[]): Price[] {
  return prices.map(p => norm(p.model) === 'gemini-3.8-flash' && !p.prior && p.input === .75 && p.output === 3.75 && p.cached === .075 && p.asOf === '2026-12-31'
    ? PRICES.find(x => x.model === 'gemini-3.8-flash')! : p)
}

/** Rows that count toward totals: real rows when any exist; sample only when
 *  nothing real exists yet (and then everything is labelled SAMPLE). Sample
 *  never mixes into real totals. */
export function effectiveRows(rows: Usage[]): { rows: Usage[]; sampleOnly: boolean; hasSample: boolean } {
  const real = rows.filter(r => !r.sample)
  const hasSample = rows.some(r => r.sample)
  return real.length ? { rows: real, sampleOnly: false, hasSample } : { rows, sampleOnly: hasSample, hasSample }
}

const dayMs = 864e5
const parseDay = (s: string) => Date.parse(s + 'T00:00:00Z')
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10)

export function summarize(rows: Usage[], prices: Price[], now: Date = new Date()) {
  const eff = effectiveRows(rows)
  const priced = eff.rows.map(r => ({ ...r, cost: cost(r, prices) }))
  const known = priced.filter(r => r.cost != null)
  const unknown = priced.filter(r => r.cost == null)
  const group = (k: 'model' | 'feature' | 'date') => {
    const m = new Map<string, { key: string; cost: number; calls: number; tokens: number }>()
    for (const r of known) {
      const e = m.get(r[k]) || { key: r[k], cost: 0, calls: 0, tokens: 0 }
      e.cost += r.cost!; e.calls += r.calls; e.tokens += totalTokens(r); m.set(r[k], e)
    }
    return [...m.values()].sort((a, b) => b.cost - a.cost)
  }
  const total = known.reduce((a, r) => a + r.cost!, 0)
  // Pace/projection use KNOWN-model rows only: unknown-model dates must not
  // extend the span and dilute the pace. Unknown cost stays unknown.
  const knownDates = [...new Set(known.map(r => r.date))].sort()
  const firstDate = knownDates[0] ?? null
  const lastDate = knownDates[knownDates.length - 1] ?? null
  const spanDays = firstDate && lastDate ? Math.max(1, Math.round((parseDay(lastDate) - parseDay(firstDate)) / dayMs) + 1) : 0
  // Recent pace: cost in the last up-to-30 days of actual data, ending at the
  // last known date — old spend does not dilute (or inflate) current pace.
  const windowDays = Math.min(spanDays, 30)
  const windowStart = lastDate && windowDays ? isoDay(parseDay(lastDate) - (windowDays - 1) * dayMs) : null
  const windowTotal = windowStart ? known.filter(r => r.date >= windowStart).reduce((a, r) => a + r.cost!, 0) : 0
  const daily = windowDays ? windowTotal / windowDays : 0
  const today = isoDay(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const dataAgeDays = lastDate ? Math.round((parseDay(today) - parseDay(lastDate)) / dayMs) : null
  const staleData = dataAgeDays != null && dataAgeDays > 7
  const futureData = dataAgeDays != null && dataAgeDays < 0
  const dim = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate()
  const monthPrefix = today.slice(0, 7)
  const currentMonthTotal = known.filter(r => r.date.startsWith(monthPrefix)).reduce((a, r) => a + r.cost!, 0)
  const paceEquivalentMonth = daily * dim // hypothetical only, labelled as such when stale
  let projected: number | null = null
  let projectionBasis = 'No priced data yet — nothing to project.'
  if (lastDate && daily > 0 && !futureData) {
    if (lastDate.startsWith(monthPrefix)) {
      const remaining = dim - Number(lastDate.slice(8, 10))
      projected = currentMonthTotal + daily * remaining
      projectionBasis = `Month-to-date ${money(currentMonthTotal)} + ${money(daily)}/day recent pace × ${remaining} remaining day(s) after last data (${lastDate}).`
    } else if (!staleData) {
      projected = currentMonthTotal + daily * (dim - Number(today.slice(8, 10)) + 1)
      projectionBasis = `No data this month yet; recent pace ${money(daily)}/day (last data ${lastDate}, ${dataAgeDays} day(s) ago) applied to the rest of this month.`
    } else {
      projectionBasis = `Stale data: last priced row is ${lastDate} (${dataAgeDays} days ago). Pace then was ${money(daily)}/day — not projected onto this month.`
    }
  } else if (futureData) {
    projectionBasis = `Last priced row is future-dated (${lastDate}) — check the import; no projection.`
  } else if (lastDate) {
    projectionBasis = 'Priced rows total $0 at current rates — no pace to project.'
  }
  return {
    total, unknown, byModel: group('model'), byFeature: group('feature'),
    byDay: group('date').sort((a, b) => a.key.localeCompare(b.key)),
    calls: eff.rows.reduce((a, r) => a + r.calls, 0),
    tokens: eff.rows.reduce((a, r) => a + totalTokens(r), 0),
    days: spanDays, spanDays, firstDate, lastDate, windowDays, windowStart,
    daily, projected, paceEquivalentMonth, projectionBasis,
    dataAgeDays, staleData, futureData, currentMonthTotal,
    lowConfidence: spanDays > 0 && spanDays < 3,
    sampleOnly: eff.sampleOnly, hasSample: eff.hasSample, priced,
  }
}

export function switchSaving(rows: Usage[], prices: Price[], from: string, to: string) {
  const target = findPrice(to, prices); if (!target) return null
  let cur = 0, next = 0, n = 0
  for (const r of effectiveRows(rows).rows.filter(r => norm(r.model) === norm(from))) {
    const c = cost(r, prices); if (c == null) continue
    cur += c; next += cost({ ...r, model: to }, prices)!; n++
  }
  return { rows: n, current: cur, switched: next, saving: cur - next, pct: cur ? 100 * (cur - next) / cur : 0 }
}

export function estimate(calls: number, inPer: number, outPer: number, model: string, prices: Price[], cachedPct = 0) {
  const p = findPrice(model, prices)
  if (!p || [calls, inPer, outPer].some(x => !isFinite(x) || x < 0)) return null
  const inp = calls * inPer, out = calls * outPer
  const cached = inp * Math.min(100, Math.max(0, cachedPct)) / 100
  // Estimator cached % is a share of input (subset shape); date '' = current rate.
  return { calls, inputTokens: inp, outputTokens: out, cachedTokens: cached, cost: cost({ id: 'e', date: '', model, feature: 'estimate', inputTokens: inp, outputTokens: out, cachedTokens: cached, cachedMode: 'subset', calls }, prices)! }
}

// ---------- import ----------
const num = (v: unknown) => { if (v == null || v === '') return NaN; const n = Number(String(v).replace(/[,_\s]/g, '')); return isFinite(n) && n >= 0 ? n : NaN }
export function validDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return false
  const d = new Date(s.slice(0, 10) + 'T00:00:00Z')
  return !isNaN(+d) && d.toISOString().slice(0, 10) === s.slice(0, 10)
}

/** Stable content identity for dedupe. Same file re-imported => same keys. */
export function rowKey(u: Usage): string {
  return [u.date, norm(u.model), norm(u.feature), u.calls, u.inputTokens,
    u.cachedTokens || 0, u.cacheCreationTokens || 0, u.outputTokens,
    u.cachedMode || 'subset'].join('|')
}
const hash = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36) }

type RowResult = { row: Usage | null; warning?: string }
function row(oIn: Record<string, unknown>, i: number, opt: CachedOption): RowResult {
  // Anthropic/OpenAI API-shaped rows nest token counts under `usage`.
  const nested = oIn.usage && typeof oIn.usage === 'object' ? oIn.usage as Record<string, unknown> : {}
  const o: Record<string, unknown> = { ...oIn, ...nested }
  const details = (o.prompt_tokens_details || o.input_tokens_details) as Record<string, unknown> | undefined
  if (details && typeof details === 'object' && o.cached_tokens == null) o.cached_tokens = details.cached_tokens
  const g = (...ks: string[]) => {
    for (const k of ks) {
      const hit = Object.keys(o).find(x => norm(x) === norm(k))
      if (hit != null && o[hit] !== '' && o[hit] != null) return o[hit]
    }
    return undefined
  }
  const date = String(g('date', 'day', 'timestamp', 'created', 'created_at') ?? '').slice(0, 10)
  const model = String(g('model', 'model_id', 'deployment') ?? '').trim()
  const inp = num(g('input_tokens', 'inputTokens', 'prompt_tokens', 'input'))
  const out = num(g('output_tokens', 'outputTokens', 'completion_tokens', 'output'))
  if (!validDate(date) || !model || isNaN(inp) || isNaN(out)) return { row: null }
  const anthropicRead = num(g('cache_read_input_tokens'))
  const anthropicCreate = num(g('cache_creation_input_tokens'))
  const genericCreate = num(g('cache_creation_tokens'))
  const rowMode = String(g('cached_mode', 'cachedMode') ?? '').toLowerCase()
  const genericCached = num(g('cached_tokens', 'cachedTokens', 'cache_read_tokens'))
  const calls = num(g('calls', 'requests', 'count'))
  let cached = 0, creation = 0, mode: CachedMode, warning: string | undefined
  if (!isNaN(anthropicRead) || !isNaN(anthropicCreate)) {
    // Anthropic shape: input_tokens excludes cache tokens — they are extra.
    mode = 'additional'
    cached = isNaN(anthropicRead) ? 0 : anthropicRead
    creation = isNaN(anthropicCreate) ? 0 : anthropicCreate
  } else {
    cached = isNaN(genericCached) ? 0 : genericCached
    creation = isNaN(genericCreate) ? 0 : genericCreate
    if (rowMode === 'additional' || rowMode === 'subset') {
      // Per-row mode (e.g. our own audit CSV re-imported) beats the import option.
      if (rowMode === 'subset' && cached > inp)
        return { row: null, warning: 'row says cached is part of input but cached_tokens exceeds input_tokens — skipped rather than undercounted' }
      mode = rowMode
    }
    else if (opt === 'additional') mode = 'additional'
    else if (opt === 'subset') {
      if (cached > inp) return { row: null, warning: 'cached_tokens exceeds input_tokens but import is set to "cached is part of input" — row skipped rather than undercounted; switch the cached-token option if cached is extra' }
      mode = 'subset'
    } else if (cached > inp) {
      mode = 'additional'
      warning = 'cached_tokens exceeds input_tokens, so cached was treated as extra on top of input (Anthropic shape), not part of it'
    } else mode = 'subset'
  }
  const u: Usage = {
    id: '', date, model,
    feature: String(g('feature', 'app', 'route', 'tag') ?? 'untagged').trim() || 'untagged',
    inputTokens: inp, outputTokens: out, cachedTokens: cached,
    cacheCreationTokens: creation, cachedMode: mode,
    calls: isNaN(calls) ? 1 : calls,
    ...(o.sample === true || String(g('data_kind') ?? '').toUpperCase() === 'SAMPLE' ? { sample: true } : {}),
  }
  u.id = `imp-${hash(rowKey(u))}-${i}`
  return { row: u, warning }
}

export function parseCSV(text: string, opt: CachedOption = 'auto') {
  const lines = text.trim().split(/\r?\n/).filter(Boolean)
  if (lines.length < 2) return { rows: [] as Usage[], errors: ['Need a header row plus data'] }
  const split = (l: string) => {
    const a: string[] = []; let c = '', q = false
    for (let i = 0; i < l.length; i++) {
      if (l[i] == '"') { if (q && l[i + 1] == '"') { c += '"'; i++ } else q = !q }
      else if (l[i] == ',' && !q) { a.push(c); c = '' } else c += l[i]
    }
    a.push(c); return a.map(x => x.trim())
  }
  const h = split(lines[0]); const rows: Usage[] = []; const errors: string[] = []; let bad = 0
  lines.slice(1).forEach((l, i) => {
    const v = split(l); const o = Object.fromEntries(h.map((k, j) => [k, v[j]]))
    const r = row(o, i, opt)
    if (r.row) rows.push(r.row); else bad++
    if (r.warning && !errors.includes(r.warning)) errors.push(r.warning)
  })
  if (bad) errors.unshift(`Skipped ${bad} invalid row(s) — bad date/model/tokens are never guessed`)
  return { rows, errors }
}

export function parseImport(text: string, opt: CachedOption = 'auto') {
  const t = text.trim()
  if (!t) return { rows: [] as Usage[], errors: ['Paste CSV or JSON first'] }
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const j = JSON.parse(t)
      if (j && !Array.isArray(j) && (j.app === 'modelmeter' || j.backupVersion != null))
        return { rows: [] as Usage[], errors: ['That is a ModelMeter backup — use “Restore backup” so prices, budget, settings and cached-token modes come back too.'] }
      const arr = Array.isArray(j) ? j : (j.usage || j.rows || j.data)
      if (!Array.isArray(arr)) return { rows: [] as Usage[], errors: ['JSON must be an array or {usage:[...]} (use Restore backup for a ModelMeter backup file)'] }
      const rows: Usage[] = []; const errors: string[] = []; let bad = 0
      arr.forEach((o: any, i: number) => {
        const r = o && typeof o === 'object' ? row(o, i, opt) : { row: null }
        if (r.row) rows.push(r.row); else bad++
        if ((r as RowResult).warning && !errors.includes((r as RowResult).warning!)) errors.push((r as RowResult).warning!)
      })
      if (bad) errors.unshift(`Skipped ${bad} invalid row(s)`)
      return { rows, errors }
    } catch { return { rows: [] as Usage[], errors: ['Invalid JSON'] } }
  }
  return parseCSV(t, opt)
}

/** Merge imported/manual rows: purge SAMPLE on first real data, dedupe by
 *  stable content identity (multiset — legit identical rows in one file keep
 *  their count; re-importing the same file adds nothing). */
export function mergeImport(existing: Usage[], incoming: Usage[]) {
  const realIncoming = incoming.filter(r => !r.sample)
  const samplePurged = realIncoming.length > 0 && existing.some(r => r.sample)
  const base = samplePurged ? existing.filter(r => !r.sample) : [...existing]
  const counts = new Map<string, number>()
  for (const r of base) counts.set(rowKey(r), (counts.get(rowKey(r)) || 0) + 1)
  const usedIds = new Set(base.map(r => r.id))
  let added = 0, duplicates = 0
  for (const r of incoming) {
    const k = rowKey(r); const c = counts.get(k) || 0
    if (c > 0 && !r.sample) { counts.set(k, c - 1); duplicates++; continue }
    let id = r.id || `imp-${hash(k)}`
    let n = 2
    while (usedIds.has(id)) id = `${r.id || 'imp-' + hash(k)}-${n++}`
    usedIds.add(id); base.push({ ...r, id }); added++
  }
  return { rows: base, added, duplicates, samplePurged }
}

export function validateUsage(u: Usage): string | null {
  if (!validDate(u.date)) return 'Date must be a real YYYY-MM-DD date.'
  if (!u.model.trim()) return 'Model is required.'
  for (const [label, v] of [['calls', u.calls], ['input tokens', u.inputTokens], ['cached tokens', u.cachedTokens], ['cache-creation tokens', u.cacheCreationTokens || 0], ['output tokens', u.outputTokens]] as const)
    if (!isFinite(v) || v < 0) return `${label} must be a number ≥ 0.`
  if ((u.cachedMode || 'subset') === 'subset' && u.cachedTokens > u.inputTokens)
    return 'Cached tokens exceed input tokens, but this row says cached is part of input — switch it to "extra on top" or fix the numbers (never silently undercounted).'
  return null
}

/** Edit-in-place. Editing a SAMPLE row makes it real and purges the other
 *  sample rows, same as a first real import/add. */
export function updateRow(rows: Usage[], id: string, patch: Partial<Usage>) {
  const target = rows.find(r => r.id === id)
  if (!target) return { rows, error: 'Row not found.' }
  const next: Usage = { ...target, ...patch, id: target.id, sample: false }
  const error = validateUsage(next)
  if (error) return { rows, error }
  const rest = target.sample ? rows.filter(r => r.id === id || !r.sample) : rows
  return { rows: rest.map(r => (r.id === id ? next : r)), error: null as string | null }
}
export const deleteRow = (rows: Usage[], id: string) => rows.filter(r => r.id !== id)

// ---------- export / backup ----------
export const safeCell = (s: unknown) => { const v = String(s ?? ''); return /^[=+\-@\t\r]/.test(v) ? "'" + v : v }
export function toCSV(rows: Usage[], prices: Price[]) {
  const esc = (v: unknown) => `"${safeCell(v).replace(/"/g, '""')}"`
  return ['date,model,feature,calls,input_tokens,cached_tokens,cache_creation_tokens,cached_mode,output_tokens,cost_usd_or_unknown,data_kind',
    ...rows.map(r => {
      const c = cost(r, prices)
      return [r.date, r.model, r.feature, r.calls, r.inputTokens, r.cachedTokens, r.cacheCreationTokens || 0,
        r.cachedMode || 'subset', r.outputTokens, c == null ? 'unknown' : c.toFixed(6),
        r.sample ? 'SAMPLE' : 'real'].map(esc).join(',')
    })].join('\n')
}
export const safeUrl = (u: string) => /^https?:\/\//i.test(u) ? u : '#'
export const money = (n: number) => '$' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })

// Backup is built field-by-field: API keys or any other stray fields on the
// in-memory objects can never leak into an export (there are no keys by design).
const cleanRow = (r: Usage): Usage => ({
  id: r.id, date: r.date, model: r.model, feature: r.feature, calls: r.calls,
  inputTokens: r.inputTokens, outputTokens: r.outputTokens, cachedTokens: r.cachedTokens,
  cacheCreationTokens: r.cacheCreationTokens || 0, cachedMode: r.cachedMode || 'subset',
  ...(r.sample ? { sample: true } : {}),
})
const cleanPrice = (p: Price): Price => ({
  model: p.model, provider: p.provider, input: p.input, output: p.output,
  ...(p.cached != null ? { cached: p.cached } : {}),
  ...(p.cacheWrite != null ? { cacheWrite: p.cacheWrite } : {}),
  asOf: p.asOf, source: safeUrl(p.source) === '#' ? '#' : p.source,
  ...(p.note ? { note: p.note } : {}),
  ...(p.prior ? { prior: { ...p.prior } } : {}),
})
export function makeBackup(state: { rows: Usage[]; prices: Price[]; budget: number; settings: Settings }, exportedAt = new Date().toISOString()) {
  return {
    app: 'modelmeter', backupVersion: 2, appVersion: '0.2.0', exportedAt,
    rows: state.rows.map(cleanRow),
    prices: state.prices.map(cleanPrice),
    budget: state.budget,
    settings: {
      cachedMode: state.settings.cachedMode,
      priceProvenance: state.settings.priceProvenance
        ? { source: state.settings.priceProvenance.source, checkedAt: state.settings.priceProvenance.checkedAt, count: state.settings.priceProvenance.count }
        : null,
    },
  }
}

function sanitizeRow(o: any, i: number): Usage | null {
  if (!o || typeof o !== 'object') return null
  const u: Usage = {
    id: typeof o.id === 'string' && o.id ? o.id : '',
    date: String(o.date ?? '').slice(0, 10),
    model: String(o.model ?? '').trim(),
    feature: String(o.feature ?? 'untagged').trim() || 'untagged',
    inputTokens: num(o.inputTokens), outputTokens: num(o.outputTokens),
    cachedTokens: num(o.cachedTokens ?? 0), cacheCreationTokens: num(o.cacheCreationTokens ?? 0),
    cachedMode: o.cachedMode === 'additional' ? 'additional' : 'subset',
    calls: num(o.calls ?? 1),
    ...(o.sample === true ? { sample: true } : {}),
  }
  if ([u.inputTokens, u.outputTokens, u.cachedTokens, u.cacheCreationTokens!, u.calls].some(isNaN)) return null
  if (validateUsage(u)) return null
  if (!u.id) u.id = `imp-${hash(rowKey(u))}-${i}`
  return u
}
function sanitizePrice(o: any): Price | null {
  if (!o || typeof o !== 'object') return null
  const model = String(o.model ?? '').trim()
  const input = num(o.input), output = num(o.output)
  const cached = o.cached == null ? undefined : num(o.cached)
  const cacheWrite = o.cacheWrite == null ? undefined : num(o.cacheWrite)
  const asOf = String(o.asOf ?? '').slice(0, 10)
  if (!model || isNaN(input) || isNaN(output) || (cached != null && isNaN(cached)) || (cacheWrite != null && isNaN(cacheWrite)) || !validDate(asOf)) return null
  let prior: Price['prior']
  if (o.prior && typeof o.prior === 'object') {
    const pi = num(o.prior.input), po = num(o.prior.output)
    const pc = o.prior.cached == null ? undefined : num(o.prior.cached)
    const pw = o.prior.cacheWrite == null ? undefined : num(o.prior.cacheWrite)
    const until = String(o.prior.until ?? '').slice(0, 10)
    if (!isNaN(pi) && !isNaN(po) && (pc == null || !isNaN(pc)) && (pw == null || !isNaN(pw)) && validDate(until))
      prior = { until, input: pi, output: po, ...(pc != null ? { cached: pc } : {}), ...(pw != null ? { cacheWrite: pw } : {}) }
  }
  return {
    model, provider: String(o.provider ?? 'Custom').trim() || 'Custom', input, output,
    ...(cached != null ? { cached } : {}), ...(cacheWrite != null ? { cacheWrite } : {}),
    asOf, source: typeof o.source === 'string' && safeUrl(o.source) !== '#' ? o.source : '#',
    ...(typeof o.note === 'string' && o.note ? { note: o.note } : {}),
    ...(prior ? { prior } : {}),
  }
}

export function parseBackup(text: string) {
  let j: any
  try { j = JSON.parse(text) } catch { return { ok: false as const, errors: ['Backup is not valid JSON.'] } }
  if (!j || typeof j !== 'object' || !Array.isArray(j.rows))
    return { ok: false as const, errors: ['Not a ModelMeter backup (needs a rows array). Nothing changed.'] }
  const errors: string[] = []
  const rows: Usage[] = []; let badRows = 0
  const seenIds = new Set<string>()
  j.rows.forEach((o: any, i: number) => {
    const r = sanitizeRow(o, i)
    if (!r) { badRows++; return }
    let id = r.id, n = 2
    while (seenIds.has(id)) id = `${r.id}-${n++}`
    seenIds.add(id); rows.push({ ...r, id })
  })
  if (badRows) errors.push(`Skipped ${badRows} invalid row(s) in backup.`)
  let prices: Price[] = []
  if (Array.isArray(j.prices)) {
    const seen = new Set<string>(); let badPrices = 0
    for (const o of j.prices) {
      const p = sanitizePrice(o)
      if (!p) { badPrices++; continue }
      if (seen.has(norm(p.model))) continue
      seen.add(norm(p.model)); prices.push(p)
    }
    if (badPrices) errors.push(`Skipped ${badPrices} invalid price(s) in backup.`)
  }
  if (!prices.length) { prices = migratePrices(PRICES); errors.push('Backup had no usable prices — shipped dated table restored instead.') }
  else prices = migratePrices(prices)
  const budget = isFinite(Number(j.budget)) && Number(j.budget) >= 0 ? Number(j.budget) : 100
  if (budget !== Number(j.budget)) errors.push('Backup budget was invalid — reset to $100.')
  const s = j.settings && typeof j.settings === 'object' ? j.settings : {}
  const settings: Settings = {
    cachedMode: ['auto', 'subset', 'additional'].includes(s.cachedMode) ? s.cachedMode : 'auto',
    priceProvenance: s.priceProvenance && typeof s.priceProvenance === 'object'
      && typeof s.priceProvenance.source === 'string' && typeof s.priceProvenance.checkedAt === 'string'
      ? { source: s.priceProvenance.source, checkedAt: s.priceProvenance.checkedAt, count: num(s.priceProvenance.count) || 0 }
      : null,
  }
  return { ok: true as const, rows, prices, budget, settings, errors }
}

// ---------- OpenRouter live prices (no key, zero LLM calls) ----------
/** Map OpenRouter /models payload to prices. pricing.prompt/completion are
 *  per-token strings => per-1M = value * 1e6. Negative/variable ("-1") or
 *  unparseable rates are skipped (unknown, never $0); a real "0" stays $0. */
export function parseOpenRouter(payload: unknown, checkedAt: string): Price[] {
  const data = (payload as any)?.data
  if (!Array.isArray(data)) return []
  const asOf = checkedAt.slice(0, 10)
  const out: Price[] = []
  for (const m of data) {
    if (!m || typeof m !== 'object' || typeof m.id !== 'string' || !m.id.trim()) continue
    const modalities = m.architecture?.output_modalities
    if (Array.isArray(modalities) && modalities.length && !modalities.includes('text')) continue
    const pr = m.pricing
    if (!pr || typeof pr !== 'object') continue
    const perM = (v: unknown) => {
      if (v == null || v === '') return NaN
      const n = Number(v)
      return isFinite(n) && n >= 0 ? n * 1e6 : NaN
    }
    const input = perM(pr.prompt), output = perM(pr.completion)
    if (isNaN(input) || isNaN(output)) continue
    const cached = perM(pr.input_cache_read)
    const cacheWrite = perM(pr.input_cache_write)
    const providerRaw = m.id.includes('/') ? m.id.split('/')[0] : 'OpenRouter'
    out.push({
      model: m.id.trim(),
      provider: providerRaw.charAt(0).toUpperCase() + providerRaw.slice(1),
      input, output,
      ...(isNaN(cached) ? {} : { cached }),
      ...(isNaN(cacheWrite) ? {} : { cacheWrite }),
      asOf, source: OPENROUTER_URL,
      note: `OpenRouter list price, checked ${checkedAt}`,
    })
  }
  return out
}

const suffixOf = (model: string) => norm(model.split('/').pop()!.replace(/:.*$/, ''))
/** Apply fetched prices: update matched models (exact id, else id suffix),
 *  add the rest, keep unmatched current prices. Date-aware `prior` history is
 *  always preserved so old usage keeps its old rate. */
export function applyOpenRouterPrices(current: Price[], fetched: Price[]) {
  const prices = current.map(p => ({ ...p }))
  const byExact = new Map(prices.map((p, i) => [norm(p.model), i]))
  const bySuffix = new Map<string, number>()
  prices.forEach((p, i) => { if (!bySuffix.has(suffixOf(p.model))) bySuffix.set(suffixOf(p.model), i) })
  // Prefer canonical ids over ":free"-style variants when both match one row.
  const ordered = [...fetched].sort((a, b) => Number(a.model.includes(':')) - Number(b.model.includes(':')))
  const updatedIdx = new Set<number>()
  let updated = 0, added = 0
  for (const f of ordered) {
    const idx = byExact.get(norm(f.model)) ?? (!updatedIdx.has(bySuffix.get(suffixOf(f.model)) ?? -1) ? bySuffix.get(suffixOf(f.model)) : undefined)
    if (idx != null && !updatedIdx.has(idx)) {
      const old = prices[idx]
      prices[idx] = {
        ...f, model: old.model, provider: old.provider,
        ...(old.prior ? { prior: old.prior, note: `${f.note}; date-aware prior rate through ${old.prior.until} preserved` } : {}),
      }
      updatedIdx.add(idx); updated++
    } else if (idx == null) {
      byExact.set(norm(f.model), prices.length)
      prices.push(f); added++
    }
    // else: variant of an already-updated model — not added as a duplicate row
  }
  return { prices, updated, added, kept: current.length - updated }
}

export type FetchLike = (url: string, init?: unknown) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>
/** Fetch live prices. Any failure returns ok:false and NO prices — the caller
 *  keeps the dated table and labels it with its as-of dates, never fake-live. */
export async function fetchOpenRouterPrices(fetchFn: FetchLike, now: Date = new Date()) {
  const checkedAt = now.toISOString()
  try {
    const res = await fetchFn(OPENROUTER_URL, { headers: { Accept: 'application/json' } })
    if (!res.ok) return { ok: false as const, error: `OpenRouter returned HTTP ${res.status ?? '?'}`, checkedAt }
    const prices = parseOpenRouter(await res.json(), checkedAt)
    if (!prices.length) return { ok: false as const, error: 'OpenRouter response had no usable prices', checkedAt }
    return { ok: true as const, prices, checkedAt, source: OPENROUTER_URL }
  } catch (e) {
    return { ok: false as const, error: `Could not reach OpenRouter (${e instanceof Error ? e.message : 'network error'})`, checkedAt }
  }
}

export function sample(): Usage[] {
  const d = (n: number) => new Date(Date.now() - n * dayMs).toISOString().slice(0, 10)
  return [
    { id: 's1', date: d(2), model: 'claude-sonnet-5.6', feature: 'support-chat (SAMPLE)', inputTokens: 4200000, outputTokens: 900000, cachedTokens: 3000000, cacheCreationTokens: 0, cachedMode: 'subset', calls: 8200, sample: true },
    { id: 's2', date: d(1), model: 'gemini-3.5-flash-lite', feature: 'classifier (SAMPLE)', inputTokens: 9000000, outputTokens: 700000, cachedTokens: 0, cacheCreationTokens: 0, cachedMode: 'subset', calls: 45000, sample: true },
    { id: 's3', date: d(0), model: 'gpt-5.4-mini', feature: 'summaries (SAMPLE)', inputTokens: 2600000, outputTokens: 1100000, cachedTokens: 500000, cacheCreationTokens: 0, cachedMode: 'subset', calls: 3100, sample: true },
    { id: 's4', date: d(0), model: 'claude-haiku-5.5', feature: 'support-chat (SAMPLE)', inputTokens: 1800000, outputTokens: 420000, cachedTokens: 900000, cacheCreationTokens: 0, cachedMode: 'subset', calls: 6100, sample: true },
  ]
}
