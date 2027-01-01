import { describe, it, expect } from 'vitest'
import {
  PRICES, DEFAULT_SETTINGS, cost, summarize, parseImport, switchSaving, estimate, toCSV, safeUrl,
  migratePrices, mergeImport, updateRow, deleteRow, makeBackup, parseBackup, sample,
  parseOpenRouter, applyOpenRouterPrices, fetchOpenRouterPrices, rowKey, type Usage,
} from './lib'
const r = (model: string, i: number, o: number, c = 0): Usage => ({ id: model, date: '2026-12-31', model, feature: 'chat', inputTokens: i, outputTokens: o, cachedTokens: c, calls: 10 })

describe('ModelMeter core (preserved)', () => {
  it('hand-checked cost with cache: sonnet 1M fresh? (2M in,1M cached,1M out)=2+0.1+10', () => { expect(cost(r('claude-sonnet-5.6', 2e6, 1e6, 1e6), PRICES)).toBeCloseTo(12.1, 6) })
  it('unknown model stays unknown, never guessed', () => { const s = summarize([r('no-such-model-xyz', 1e6, 1e6), r('gemini-2.5-flash-lite', 1e6, 1e6)], PRICES); expect(s.unknown).toHaveLength(1); expect(s.total).toBeCloseTo(.5, 6) })
  it('CSV import aliases + hostile rows skipped', () => { const x = parseImport('date,model,feature,requests,prompt_tokens,completion_tokens\n2026-12-31,gemini-3.5-flash-lite,chat,5,1000,200\n2026-02-30,gemini-3.5-flash-lite,chat,5,1000,200\n2026-12-31,,chat,5,-9,200'); expect(x.rows).toHaveLength(1); expect(x.errors[0]).toContain('2') })
  it('JSON import + quoted CSV formula guard in export', () => { const x = parseImport('[{"date":"2026-12-31","model":"gpt-5.4-mini","feature":"=cmd","input_tokens":1000000,"output_tokens":0}]'); expect(x.rows).toHaveLength(1); expect(toCSV(x.rows, PRICES)).toContain('"\'=cmd"') })
  it('switch saving direction: sonnet->haiku saves, reverse costs more', () => { const rows = [r('claude-sonnet-5.6', 1e6, 1e6)]; expect(switchSaving(rows, PRICES, 'claude-sonnet-5.6', 'claude-haiku-5.5')!.saving).toBeCloseTo(11.4, 6); expect(switchSaving([r('claude-haiku-5.5', 1e6, 1e6)], PRICES, 'claude-haiku-5.5', 'claude-sonnet-5.6')!.saving).toBeLessThan(0) })
  it('estimator: 1000 calls 2k/500 flash-lite = 0.6+1.25', () => { expect(estimate(1000, 2000, 500, 'gemini-3.5-flash-lite', PRICES)!.cost).toBeCloseTo(1.85, 6); expect(estimate(-1, 1, 1, 'gemini-3.5-flash-lite', PRICES)).toBeNull() })
  it('unsafe source links blocked', () => { expect(safeUrl('javascript:alert(1)')).toBe('#'); expect(safeUrl('https://example.com')).toContain('https') })
  it('date-aware Gemini price: 2026-12-31 promo $4.50, 2027-01-01 $9.00, exactly 2x', () => { const dec = { ...r('gemini-3.8-flash', 1e6, 1e6), date: '2026-12-31' }; const jan = { ...dec, date: '2027-01-01' }; expect(cost(dec, PRICES)).toBeCloseTo(4.5, 6); expect(cost(jan, PRICES)).toBeCloseTo(9, 6); expect(cost(jan, PRICES)! / cost(dec, PRICES)!).toBeCloseTo(2, 6) })
  it('date-aware cached rate + estimator uses current rate', () => { const dec = { ...r('gemini-3.8-flash', 1e6, 0, 1e6), date: '2026-12-31' }; expect(cost(dec, PRICES)).toBeCloseTo(.075, 6); expect(cost({ ...dec, date: '2027-01-01' }, PRICES)).toBeCloseTo(.15, 6); expect(estimate(1000, 1000, 1000, 'gemini-3.8-flash', PRICES)!.cost).toBeCloseTo(9, 6) })
  it('v0.1.0 stored promo price migrates, user-edited price untouched', () => { const old = PRICES.map(p => p.model === 'gemini-3.8-flash' ? { model: p.model, provider: 'Google', input: .75, output: 3.75, cached: .075, asOf: '2026-12-31', source: p.source } : p); const m = migratePrices(old).find(p => p.model === 'gemini-3.8-flash')!; expect(m.input).toBe(1.5); expect(m.prior?.until).toBe('2026-12-31'); const edited = old.map(p => p.model === 'gemini-3.8-flash' ? { ...p, input: .8 } : p); expect(migratePrices(edited).find(p => p.model === 'gemini-3.8-flash')!.input).toBe(.8) })
  it('cached clamped to input in subset mode, negative tokens not negative cost', () => { expect(cost(r('gemini-2.5-flash-lite', 100, 0, 99999), PRICES)).toBeGreaterThanOrEqual(0) })
})

describe('dedupe + sample purge', () => {
  const csv = 'date,model,feature,calls,input_tokens,cached_tokens,output_tokens\n2027-01-01,gemini-3.5-flash-lite,chat,5,1000000,0,1000000\n2027-01-01,gemini-3.5-flash-lite,chat,5,1000000,0,1000000'
  it('re-importing the same file adds nothing and reports duplicates', () => {
    const first = mergeImport(sample(), parseImport(csv).rows)
    expect(first.added).toBe(2); expect(first.samplePurged).toBe(true) // identical rows in one file keep their count
    const second = mergeImport(first.rows, parseImport(csv).rows)
    expect(second.added).toBe(0); expect(second.duplicates).toBe(2); expect(second.rows).toHaveLength(2)
    expect(summarize(second.rows, PRICES).total).toBeCloseTo(2 * 2.8, 6)
  })
  it('stable row identity ignores id, respects content', () => {
    const a = parseImport(csv).rows[0]
    expect(rowKey({ ...a, id: 'zzz' })).toBe(rowKey(a))
    expect(rowKey({ ...a, outputTokens: 1 })).not.toBe(rowKey(a))
  })
  it('sample never mixes into real totals or unlabelled exports', () => {
    const mixed = [...sample(), { ...r('gemini-2.5-flash-lite', 1e6, 1e6), id: 'real1' }]
    const s = summarize(mixed, PRICES)
    expect(s.sampleOnly).toBe(false); expect(s.total).toBeCloseTo(.5, 6); expect(s.calls).toBe(10)
    expect(toCSV(mixed, PRICES)).toContain('"SAMPLE"'); expect(toCSV(mixed, PRICES)).toContain('"real"')
    expect(summarize(sample(), PRICES).sampleOnly).toBe(true)
  })
  it('first manual add purges sample; empty import does not', () => {
    const m = mergeImport(sample(), [{ ...r('gpt-5.4-mini', 1000, 1000), id: '' }])
    expect(m.samplePurged).toBe(true); expect(m.rows.some(x => x.sample)).toBe(false)
    expect(mergeImport(sample(), []).rows).toHaveLength(4)
  })
})

describe('edit / delete rows', () => {
  it('edit-in-place changes cost; invalid edit rejected with reason', () => {
    const rows = [{ ...r('gemini-2.5-flash-lite', 1e6, 0), id: 'a' }]
    const ok = updateRow(rows, 'a', { inputTokens: 2e6 })
    expect(ok.error).toBeNull(); expect(cost(ok.rows[0], PRICES)).toBeCloseTo(.2, 6)
    const bad = updateRow(rows, 'a', { cachedTokens: 5e6 }) // subset cached > input
    expect(bad.error).toContain('never silently undercounted'); expect(bad.rows).toBe(rows)
    expect(updateRow(rows, 'a', { date: '2027-02-30' }).error).toContain('Date')
  })
  it('editing a sample row makes it real and purges other sample; delete removes', () => {
    const edited = updateRow(sample(), 's1', { feature: 'mine' })
    expect(edited.rows).toHaveLength(1); expect(edited.rows[0].sample).toBe(false)
    expect(deleteRow(edited.rows, 's1')).toHaveLength(0)
  })
})

describe('backup round-trip', () => {
  it('own export restores rows, prices (incl prior), budget and settings exactly', () => {
    const state = {
      rows: [...parseImport('[{"date":"2026-12-31","model":"gemini-3.8-flash","feature":"chat","input_tokens":1000000,"output_tokens":1000000,"cached_tokens":500000}]').rows,
        { ...r('claude-sonnet-5.6', 1e6, 0, 2e6), id: 'anth', cachedMode: 'additional' as const, cacheCreationTokens: 100000 }],
      prices: PRICES.map(p => p.model === 'gpt-5.4-mini' ? { ...p, input: .99, cacheWrite: 1.1 } : p),
      budget: 250,
      settings: { cachedMode: 'additional' as const, priceProvenance: { source: 'https://openrouter.ai/api/v1/models', checkedAt: '2027-01-01T00:00:00.000Z', count: 300 } },
    }
    const text = JSON.stringify(makeBackup(state, '2027-01-01T01:00:00.000Z'))
    const back = parseBackup(text)
    expect(back.ok).toBe(true)
    if (!back.ok) return
    expect(back.rows).toEqual(state.rows.map(x => ({ cacheCreationTokens: 0, cachedMode: 'subset', ...x })))
    expect(back.prices).toEqual(state.prices)
    expect(back.budget).toBe(250); expect(back.settings).toEqual(state.settings)
    expect(cost(back.rows[0], back.prices)).toBeCloseTo(cost(state.rows[0], state.prices)!, 9) // promo prior survived
  })
  it('secrets never leak into backup; hostile backup fields stripped/rejected', () => {
    const dirty: any = { rows: [{ ...r('gpt-5.4-mini', 1, 1), id: 'x', apiKey: 'sk-secret' }], prices: PRICES, budget: 10, settings: { ...DEFAULT_SETTINGS, api_key: 'sk-secret' } }
    expect(JSON.stringify(makeBackup(dirty))).not.toContain('sk-secret')
    const hostile = parseBackup(JSON.stringify({
      rows: [{ id: 'x', date: '2027-01-01', model: 'm', feature: 'f', inputTokens: 1, outputTokens: 1, cachedTokens: 0, calls: 1, apiKey: 'sk-secret' },
        { id: 'bad', date: 'nope', model: 'm', inputTokens: -1, outputTokens: 1 }],
      prices: [{ model: 'm', provider: 'X', input: 1, output: 2, asOf: '2027-01-01', source: 'javascript:alert(1)', token: 'sk-secret' }],
      budget: -5, settings: { cachedMode: 'bogus', priceProvenance: { source: 1 } },
    }))
    expect(hostile.ok).toBe(true)
    if (!hostile.ok) return
    expect(JSON.stringify(hostile)).not.toContain('sk-secret')
    expect(hostile.rows).toHaveLength(1); expect(hostile.prices[0].source).toBe('#')
    expect(hostile.budget).toBe(100); expect(hostile.settings.cachedMode).toBe('auto')
    expect(parseBackup('not json').ok).toBe(false)
    expect(parseBackup('{"rows":"nope"}').ok).toBe(false)
  })
  it('old v0.1 backup {rows,prices,budget} still restores with defaults', () => {
    const back = parseBackup(JSON.stringify({ rows: [{ ...r('gpt-5.4-mini', 1e6, 0), id: 'o1' }], prices: PRICES, budget: 42 }))
    expect(back.ok).toBe(true)
    if (back.ok) { expect(back.budget).toBe(42); expect(back.settings).toEqual(DEFAULT_SETTINGS) }
  })
})

describe('cached-token shapes', () => {
  it('Anthropic shape: cache_read/creation are EXTRA on top of input', () => {
    const x = parseImport('[{"date":"2027-01-01","model":"claude-sonnet-5.6","feature":"chat","input_tokens":1000000,"cache_read_input_tokens":2000000,"cache_creation_input_tokens":1000000,"output_tokens":0}]')
    expect(x.rows[0].cachedMode).toBe('additional')
    // 1M fresh*$2 + 2M read*$0.1 + 1M creation*input-rate $2 (no cache-write rate shipped) = 4.2
    expect(cost(x.rows[0], PRICES)).toBeCloseTo(4.2, 6)
    const withWrite = PRICES.map(p => p.model === 'claude-sonnet-5.6' ? { ...p, cacheWrite: 2.5 } : p)
    expect(cost(x.rows[0], withWrite)).toBeCloseTo(4.7, 6)
  })
  it('nested Anthropic usage object detected', () => {
    const x = parseImport('[{"date":"2027-01-01","model":"claude-sonnet-5.6","usage":{"input_tokens":1000000,"cache_read_input_tokens":1000000,"output_tokens":0}}]')
    expect(x.rows[0].cachedMode).toBe('additional'); expect(cost(x.rows[0], PRICES)).toBeCloseTo(2.1, 6)
  })
  it('OpenAI shape: cached is a subset of prompt_tokens (incl details)', () => {
    const x = parseImport('[{"date":"2027-01-01","model":"claude-sonnet-5.6","prompt_tokens":2000000,"prompt_tokens_details":{"cached_tokens":1000000},"completion_tokens":0}]')
    expect(x.rows[0].cachedMode).toBe('subset'); expect(cost(x.rows[0], PRICES)).toBeCloseTo(2.1, 6)
  })
  it('generic cached > input auto-detects additional with warning; explicit subset skips row', () => {
    const csv = 'date,model,input_tokens,cached_tokens,output_tokens\n2027-01-01,claude-sonnet-5.6,1000000,2000000,0'
    const auto = parseImport(csv)
    expect(auto.rows[0].cachedMode).toBe('additional'); expect(auto.errors.join(' ')).toContain('extra on top')
    expect(cost(auto.rows[0], PRICES)).toBeCloseTo(2.2, 6)
    const forced = parseImport(csv, 'subset')
    expect(forced.rows).toHaveLength(0); expect(forced.errors.join(' ')).toContain('undercounted')
    const forcedAdd = parseImport('date,model,input_tokens,cached_tokens,output_tokens\n2027-01-01,claude-sonnet-5.6,1000000,500000,0', 'additional')
    expect(cost(forcedAdd.rows[0], PRICES)).toBeCloseTo(2.05, 6) // not 1.05 subset maths
  })
})

describe('audit CSV re-import + backup guard', () => {
  it('exported CSV re-imports with cached mode, creation tokens and SAMPLE label intact', () => {
    const rows: Usage[] = [
      { id: 'a', date: '2027-01-01', model: 'claude-sonnet-5.6', feature: 'chat', inputTokens: 1e6, outputTokens: 0, cachedTokens: 2e6, cacheCreationTokens: 1e6, cachedMode: 'additional', calls: 3 },
      { ...sample()[0] },
    ]
    const back = parseImport(toCSV(rows, PRICES))
    expect(back.rows).toHaveLength(2)
    expect(back.rows[0].cachedMode).toBe('additional')
    expect(cost(back.rows[0], PRICES)).toBeCloseTo(cost(rows[0], PRICES)!, 9)
    expect(back.rows[1].sample).toBe(true)
  })
  it('a ModelMeter backup pasted into Import is redirected to Restore, not half-imported', () => {
    const text = JSON.stringify(makeBackup({ rows: sample(), prices: PRICES, budget: 5, settings: DEFAULT_SETTINGS }))
    const x = parseImport(text)
    expect(x.rows).toHaveLength(0); expect(x.errors[0]).toContain('Restore backup')
  })
})

describe('projection honesty', () => {
  const at = (date: string, model = 'gemini-2.5-flash-lite', i = 1e7, o = 0): Usage =>
    ({ id: date + model, date, model, feature: 'chat', inputTokens: i, outputTokens: o, cachedTokens: 0, calls: 1 })
  it('current month: MTD + recent pace × remaining days', () => {
    // Jan 1..10, $1/day (10M in × $0.1/1M); today Jan 10 => 10 + 1×21 = 31
    const rows = Array.from({ length: 10 }, (_, i) => at(`2027-01-${String(i + 1).padStart(2, '0')}`))
    const s = summarize(rows, PRICES, new Date('2027-01-10T12:00:00Z'))
    expect(s.daily).toBeCloseTo(1, 6); expect(s.projected).toBeCloseTo(31, 6); expect(s.staleData).toBe(false)
  })
  it('stale data is labelled and NOT projected onto the current month', () => {
    const rows = [at('2026-11-01'), at('2026-11-02')]
    const s = summarize(rows, PRICES, new Date('2027-01-15T12:00:00Z'))
    expect(s.projected).toBeNull(); expect(s.staleData).toBe(true); expect(s.dataAgeDays).toBe(74)
    expect(s.projectionBasis).toContain('Stale data'); expect(s.paceEquivalentMonth).toBeCloseTo(31, 6)
  })
  it('unknown-model rows do not extend span or dilute pace', () => {
    const known = [at('2027-01-09'), at('2027-01-10')]
    const withUnknown = [...known, at('2026-01-01', 'no-such-model'), at('2027-01-10', 'no-such-model')]
    const a = summarize(known, PRICES, new Date('2027-01-10T12:00:00Z'))
    const b = summarize(withUnknown, PRICES, new Date('2027-01-10T12:00:00Z'))
    expect(b.daily).toBeCloseTo(a.daily, 9); expect(b.projected).toBeCloseTo(a.projected!, 9)
    expect(b.unknown).toHaveLength(2); expect(b.spanDays).toBe(2)
  })
  it('recent pace window: old spend does not dilute current pace', () => {
    const rows = [at('2026-11-01', 'gemini-2.5-flash-lite', 1e9), at('2027-01-09'), at('2027-01-10')]
    const s = summarize(rows, PRICES, new Date('2027-01-10T12:00:00Z'))
    expect(s.windowDays).toBe(30); expect(s.daily).toBeCloseTo(2 / 30, 6)
  })
  it('future-dated data gets no projection; no data stays unknown', () => {
    const s = summarize([at('2027-02-01')], PRICES, new Date('2027-01-10T12:00:00Z'))
    expect(s.projected).toBeNull(); expect(s.futureData).toBe(true)
    const empty = summarize([], PRICES, new Date('2027-01-10T12:00:00Z'))
    expect(empty.projected).toBeNull(); expect(empty.total).toBe(0)
  })
})

describe('OpenRouter live prices (mocked, no network)', () => {
  const payload = { data: [
    { id: 'google/gemini-3.8-flash', pricing: { prompt: '0.0000015', completion: '0.0000075', input_cache_read: '0.00000015' } },
    { id: 'anthropic/claude-sonnet-5.6', pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000001', input_cache_write: '0.0000025' } },
    { id: 'some/free-model:free', pricing: { prompt: '0', completion: '0' } },
    { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } },
    { id: 'bad/no-price', pricing: { prompt: 'abc', completion: '0.1' } },
    { id: 'img/only', architecture: { output_modalities: ['image'] }, pricing: { prompt: '0.1', completion: '0.1' } },
  ] }
  it('parses per-token strings to per-1M, skips variable/invalid, keeps real $0', () => {
    const p = parseOpenRouter(payload, '2027-01-02T00:00:00.000Z')
    expect(p.map(x => x.model)).toEqual(['google/gemini-3.8-flash', 'anthropic/claude-sonnet-5.6', 'some/free-model:free'])
    expect(p[0].input).toBeCloseTo(1.5, 9); expect(p[0].output).toBeCloseTo(7.5, 9); expect(p[0].cached).toBeCloseTo(.15, 9)
    expect(p[1].cacheWrite).toBeCloseTo(2.5, 9); expect(p[2].input).toBe(0)
    expect(p[0].asOf).toBe('2027-01-02'); expect(p[0].source).toBe('https://openrouter.ai/api/v1/models')
    expect(parseOpenRouter({ nope: 1 }, '2027-01-02')).toEqual([])
    expect(parseOpenRouter(null, '2027-01-02')).toEqual([])
  })
  it('apply updates matched, adds new, keeps unmatched + date-aware prior', () => {
    const fetched = parseOpenRouter(payload, '2027-01-02T00:00:00.000Z')
    const r = applyOpenRouterPrices(PRICES, fetched)
    expect(r.updated).toBe(2); expect(r.added).toBe(1); expect(r.kept).toBe(4)
    const gem = r.prices.find(p => p.model === 'gemini-3.8-flash')!
    expect(gem.prior?.until).toBe('2026-12-31')
    expect(cost({ ...r2('gemini-3.8-flash'), date: '2026-12-31' }, r.prices)).toBeCloseTo(4.5, 6) // promo preserved
    expect(cost({ ...r2('no-such-model-xyz') }, r.prices)).toBeNull() // unknown stays unknown
    function r2(model: string): Usage { return { id: 'x', date: '2027-01-02', model, feature: 'chat', inputTokens: 1e6, outputTokens: 1e6, cachedTokens: 0, calls: 1 } }
  })
  it('fetch success uses no key; failure/HTTP/malformed keep dated table (no fake live)', async () => {
    let seenUrl = '', seenInit: any
    const okFetch = async (u: string, init?: unknown) => { seenUrl = u; seenInit = init; return { ok: true, status: 200, json: async () => payload } }
    const ok = await fetchOpenRouterPrices(okFetch, new Date('2027-01-02T00:00:00Z'))
    expect(ok.ok).toBe(true); expect(seenUrl).toBe('https://openrouter.ai/api/v1/models')
    expect(JSON.stringify(seenInit)).not.toMatch(/authorization|api[_-]?key/i)
    const http = await fetchOpenRouterPrices(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    expect(http.ok).toBe(false); if (!http.ok) expect(http.error).toContain('503')
    const boom = await fetchOpenRouterPrices(async () => { throw new Error('offline') })
    expect(boom.ok).toBe(false); if (!boom.ok) expect(boom.error).toContain('offline')
    const junk = await fetchOpenRouterPrices(async () => ({ ok: true, status: 200, json: async () => ({ data: 'x' }) }))
    expect(junk.ok).toBe(false)
  })
})
