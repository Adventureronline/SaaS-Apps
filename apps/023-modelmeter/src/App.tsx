import { useEffect, useMemo, useState } from 'react'
import {
  PRICES, DEFAULT_SETTINGS, sample, summarize, parseImport, mergeImport, updateRow, deleteRow,
  switchSaving, estimate, money, toCSV, safeUrl, migratePrices, makeBackup, parseBackup,
  fetchOpenRouterPrices, applyOpenRouterPrices, cost, validateUsage,
  type Price, type Usage, type Settings, type CachedOption,
} from './lib'

const load = <T,>(k: string, f: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : f() } catch { return f() } }
const today = () => new Date().toISOString().slice(0, 10)

export default function App() {
  const [rows, setRows] = useState<Usage[]>(() => load('modelmeter.rows', sample))
  const [prices, setPrices] = useState<Price[]>(() => migratePrices(load('modelmeter.prices', () => PRICES)))
  const [budget, setBudget] = useState<number>(() => load('modelmeter.budget', () => 100))
  const [settings, setSettings] = useState<Settings>(() => ({ ...DEFAULT_SETTINGS, ...load('modelmeter.settings', () => DEFAULT_SETTINGS) }))
  const [tab, setTab] = useState('Meter'); const [paste, setPaste] = useState(''); const [msg, setMsg] = useState('')
  const [from, setFrom] = useState('claude-sonnet-5.6'); const [to, setTo] = useState('claude-haiku-5.5')
  const [est, setEst] = useState({ calls: 1000, inPer: 2000, outPer: 500, model: 'gemini-3.5-flash-lite', cachedPct: 0 })
  const [editId, setEditId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Usage | null>(null)
  const [manual, setManual] = useState({ date: today(), model: 'gemini-3.5-flash-lite', feature: '', calls: 1, inputTokens: 0, cachedTokens: 0, cacheCreationTokens: 0, outputTokens: 0, cachedMode: 'subset' as 'subset' | 'additional' })
  const [priceQuery, setPriceQuery] = useState('')
  const [pendingLive, setPendingLive] = useState<{ prices: Price[]; checkedAt: string; updated: number; added: number } | null>(null)
  const [fetching, setFetching] = useState(false)
  useEffect(() => { localStorage.setItem('modelmeter.rows', JSON.stringify(rows)) }, [rows])
  useEffect(() => { localStorage.setItem('modelmeter.prices', JSON.stringify(prices)) }, [prices])
  useEffect(() => { localStorage.setItem('modelmeter.budget', JSON.stringify(budget)) }, [budget])
  useEffect(() => { localStorage.setItem('modelmeter.settings', JSON.stringify(settings)) }, [settings])

  const s = useMemo(() => summarize(rows, prices), [rows, prices])
  const sw = switchSaving(rows, prices, from, to)
  const e = estimate(est.calls, est.inPer, est.outPer, est.model, prices, est.cachedPct)
  const burnBase = s.projected ?? s.paceEquivalentMonth
  const pct = budget > 0 ? Math.min(100, 100 * burnBase / budget) : 0
  const stale = prices.filter(p => (Date.now() - Date.parse(p.asOf)) / 864e5 > 60)
  const shippedAsOf = [...new Set(PRICES.map(p => p.asOf))].sort()
  const prov = settings.priceProvenance

  const imp = () => {
    const r = parseImport(paste, settings.cachedMode)
    if (!r.rows.length) { setMsg(r.errors.join(' ') || 'Nothing imported'); return }
    const m = mergeImport(rows, r.rows)
    setRows(m.rows)
    setMsg(`Imported ${m.added} new row(s)${m.duplicates ? `, skipped ${m.duplicates} duplicate(s) already present (re-import never double-counts)` : ''}${m.samplePurged ? '; SAMPLE data cleared' : ''}. ${r.errors.join(' ')}`)
  }
  const addManual = () => {
    const u: Usage = { id: '', ...manual, feature: manual.feature.trim() || 'untagged' }
    const invalid = validateUsage(u)
    if (invalid) { setMsg(invalid); return }
    const m = mergeImport(rows, [u])
    if (m.duplicates) { setMsg('That exact row already exists — not added twice.'); return }
    setRows(m.rows); setMsg(`Row added${m.samplePurged ? '; SAMPLE data cleared' : ''}.`)
  }
  const saveEdit = () => {
    if (!draft) return
    const r = updateRow(rows, draft.id, draft)
    if (r.error) { setMsg(r.error); return }
    setRows(r.rows); setEditId(null); setDraft(null); setMsg('Row updated.')
  }
  const restore = async (f: File) => {
    const r = parseBackup(await f.text())
    if (!r.ok) { setMsg(r.errors.join(' ')); return }
    setRows(r.rows); setPrices(r.prices); setBudget(r.budget); setSettings(r.settings)
    setMsg(`Backup restored: ${r.rows.length} row(s), ${r.prices.length} price(s), budget ${money(r.budget)}, settings included. ${r.errors.join(' ')}`)
  }
  const checkLive = async () => {
    setFetching(true); setPendingLive(null)
    const r = await fetchOpenRouterPrices((u, init) => fetch(u, init as RequestInit))
    setFetching(false)
    if (!r.ok) {
      setMsg(`Live price check failed: ${r.error}. Keeping the dated price table below (shipped prices as of ${shippedAsOf.join(' … ')}${prov ? `; last successful OpenRouter check ${prov.checkedAt}` : ''}) — it is NOT live.`)
      return
    }
    const preview = applyOpenRouterPrices(prices, r.prices)
    setPendingLive({ prices: r.prices, checkedAt: r.checkedAt, updated: preview.updated, added: preview.added })
    setMsg(`OpenRouter checked ${r.checkedAt}: ${r.prices.length} usable model prices. Applying would update ${preview.updated} of your price row(s) and add ${preview.added} new model(s); date-aware prior rates and unmatched prices are kept.`)
  }
  const applyLive = () => {
    if (!pendingLive) return
    const r = applyOpenRouterPrices(prices, pendingLive.prices)
    setPrices(r.prices)
    setSettings({ ...settings, priceProvenance: { source: 'https://openrouter.ai/api/v1/models', checkedAt: pendingLive.checkedAt, count: pendingLive.prices.length } })
    setPendingLive(null)
    setMsg(`Price table refreshed from OpenRouter (checked ${pendingLive.checkedAt}): ${r.updated} updated, ${r.added} added, ${r.kept} kept as dated entries. Unknown models still stay unknown until priced.`)
  }
  const dl = (name: string, text: string, type = 'text/csv') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click() }
  const bar = (label: string, v: number, max: number) => <div className="bar" key={label}><span>{label}</span><i style={{ width: `${max ? Math.max(2, 100 * v / max) : 0}%` }} /><b>{money(v)}</b></div>
  const numField = (label: string, v: number, set: (n: number) => void) =>
    <label>{label}<input type="number" min="0" value={v} onChange={ev => set(Number(ev.target.value))} /></label>
  const shownPrices = prices.filter(p => !priceQuery || p.model.toLowerCase().includes(priceQuery.toLowerCase())).slice(0, 80)

  return <main>
    <header><div className="gauge" aria-hidden>◐</div><div><h1>MODELMETER</h1><p>Your AI bill — which model, which feature, is eating it?</p></div>
      <nav>{['Meter', 'Import', 'Switch', 'Estimate', 'Prices'].map(t => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</nav></header>
    {s.hasSample && <p className="sampleBanner" role="status">⚠ SAMPLE data{s.sampleOnly ? ' — every number below is sample only' : ' is present but excluded from totals'}.
      It is cleared automatically on your first real import or manual row, and labelled SAMPLE in exports.</p>}
    {msg && <p className="msg" role="status">{msg}</p>}

    {tab === 'Meter' && <><section className="cards">
      <article><strong>{money(s.total)}</strong><span>{s.sampleOnly ? 'SAMPLE known cost' : 'known cost'} · {s.spanDays} day span{s.firstDate ? ` (${s.firstDate} … ${s.lastDate})` : ''}</span></article>
      <article><strong>{s.projected != null ? money(s.projected) : 'unknown'}</strong><span>{s.projected != null ? `projected month-end at ${money(s.daily)}/day recent pace` : 'no honest projection from this data (see below)'}</span></article>
      <article><strong>{s.calls.toLocaleString()}</strong><span>calls · {(s.tokens / 1e6).toFixed(1)}M tokens</span></article>
      <article className={s.unknown.length ? 'warn' : ''}><strong>{s.unknown.length}</strong><span>unknown-model rows (never priced by guess, excluded from pace)</span></article></section>
      <section className="panel"><h2>Budget burn</h2>
        <label>Monthly budget $ <input type="number" min="0" value={budget} onChange={ev => setBudget(Number(ev.target.value))} /></label>
        <div className="burn"><i style={{ width: pct + '%' }} className={burnBase > budget ? 'over' : ''} /></div>
        <p>{budget > 0
          ? s.projected != null
            ? `Projected ${money(s.projected)} of ${money(budget)} (${(100 * s.projected / budget).toFixed(0)}%)${s.projected > budget ? ' — over budget at this pace' : ''}`
            : `No current projection — bar shows the hypothetical ${money(s.paceEquivalentMonth)}/month if the old pace resumed, against ${money(budget)} budget.`
          : 'Set a budget above $0.'}</p>
        <p>{s.projectionBasis}{s.lowConfidence ? ' Based on under 3 days of data — low confidence.' : ''}</p>
        {s.staleData && <p className="warnText">⚠ Stale data: last priced row {s.lastDate} ({s.dataAgeDays} days ago). Import newer usage for a current projection.</p>}
        {stale.length > 0 && <p className="warnText">⚠ {stale.length} price(s) older than 60 days — refresh in Prices before trusting totals.</p>}
        <p className="small">{prov ? `Prices: OpenRouter live table checked ${prov.checkedAt} (${prov.count} models, source ${prov.source}), plus dated entries it did not cover.` : `Prices: shipped dated table, as of ${shippedAsOf.join(' … ')} — not live. Refresh from OpenRouter in the Prices tab.`}</p></section>
      <div className="grid"><section className="panel"><h2>By model</h2>{s.byModel.length ? s.byModel.map(x => bar(x.key, x.cost, s.byModel[0]?.cost || 0)) : 'No priced rows'}</section>
        <section className="panel"><h2>By feature</h2>{s.byFeature.map(x => bar(x.key, x.cost, s.byFeature[0]?.cost || 0))}</section>
        <section className="panel"><h2>By day</h2>{s.byDay.map(x => bar(x.key, x.cost, Math.max(...s.byDay.map(y => y.cost), 0)))}</section></div>
      {s.unknown.length > 0 && <section className="panel"><h2>Unknown models — add a price, cost stays unknown until you do</h2>{[...new Set(s.unknown.map(r => r.model))].map(m => <p key={m}>{m}</p>)}</section>}
    </>}

    {tab === 'Import' && <>
      <section className="panel"><h2>Import usage — CSV or JSON, zero LLM calls</h2>
        <p>Columns: <code>date,model,feature,calls,input_tokens,cached_tokens,output_tokens</code> (aliases prompt_tokens/completion_tokens/requests accepted; Anthropic <code>cache_read_input_tokens</code>/<code>cache_creation_input_tokens</code> and nested <code>usage</code> objects understood). Bad rows are skipped and counted, never guessed. Re-importing the same file adds nothing — duplicates are reported. Sample rows are cleared on first real import.</p>
        <label>Cached tokens in my import are…
          <select value={settings.cachedMode} onChange={ev => setSettings({ ...settings, cachedMode: ev.target.value as CachedOption })}>
            <option value="auto">Auto-detect (Anthropic fields, or cached &gt; input, mean “extra”; otherwise part of input)</option>
            <option value="subset">Part of input_tokens (OpenAI shape)</option>
            <option value="additional">Extra on top of input_tokens (Anthropic shape)</option>
          </select></label>
        <p className="small">Assumption, stated plainly: OpenAI reports cached tokens inside prompt_tokens; Anthropic reports cache-read/creation tokens separately from input_tokens. The mode is stored per row, so costs never silently undercount. Cache-creation tokens price at the price table’s cache-write rate, or the input rate if none is set.</p>
        <textarea rows={9} value={paste} onChange={ev => setPaste(ev.target.value)} placeholder={'date,model,feature,calls,input_tokens,cached_tokens,output_tokens\n2026-12-31,gemini-3.5-flash-lite,chat,120,240000,0,60000'} />
        <div className="row"><button className="primary" onClick={imp}>Import</button>
          <input type="file" accept=".csv,.json,.txt" onChange={async ev => { const f = ev.target.files?.[0]; if (f) setPaste(await f.text()) }} />
          <button onClick={() => dl('modelmeter-usage.csv', toCSV(rows, prices))}>Export audit CSV</button>
          <button onClick={() => dl('modelmeter-backup.json', JSON.stringify(makeBackup({ rows, prices, budget, settings }), null, 2), 'application/json')}>JSON backup (rows + prices + budget + settings)</button>
          <label className="fileBtn">Restore backup<input type="file" accept=".json" hidden onChange={ev => { const f = ev.target.files?.[0]; if (f) restore(f) }} /></label>
          <button onClick={() => { setRows(sample()); setMsg('Sample restored (labelled SAMPLE)') }}>Reset sample</button>
          <button onClick={() => { if (confirm('Delete all usage rows?')) setRows([]) }}>Clear rows</button></div>
        <p>{rows.length} rows stored locally. No provider key, no billing API, nothing leaves the device except the optional OpenRouter price check (no key, no usage data sent).</p></section>

      <section className="panel"><h2>Add a row by hand</h2>
        <div className="form">
          <label>Date<input type="date" value={manual.date} onChange={ev => setManual({ ...manual, date: ev.target.value })} /></label>
          <label>Model<input value={manual.model} onChange={ev => setManual({ ...manual, model: ev.target.value })} /></label>
          <label>Feature<input value={manual.feature} onChange={ev => setManual({ ...manual, feature: ev.target.value })} /></label>
          {numField('Calls', manual.calls, n => setManual({ ...manual, calls: n }))}
          {numField('Input tokens', manual.inputTokens, n => setManual({ ...manual, inputTokens: n }))}
          {numField('Cached tokens', manual.cachedTokens, n => setManual({ ...manual, cachedTokens: n }))}
          {numField('Cache-creation tokens', manual.cacheCreationTokens, n => setManual({ ...manual, cacheCreationTokens: n }))}
          {numField('Output tokens', manual.outputTokens, n => setManual({ ...manual, outputTokens: n }))}
          <label>Cached is…<select value={manual.cachedMode} onChange={ev => setManual({ ...manual, cachedMode: ev.target.value as 'subset' | 'additional' })}>
            <option value="subset">part of input (OpenAI)</option><option value="additional">extra on top (Anthropic)</option></select></label>
        </div>
        <div className="row"><button className="primary" onClick={addManual}>Add row</button></div></section>

      <section className="panel"><h2>Usage rows — edit in place or delete</h2>
        {rows.length === 0 && <p>No rows yet. Import usage or add one above.</p>}
        <div className="table">{rows.map(r => {
          const c = cost(r, prices)
          if (editId === r.id && draft) return <div className="urow editing" key={r.id}>
            <div className="form">
              <label>Date<input type="date" value={draft.date} onChange={ev => setDraft({ ...draft, date: ev.target.value })} /></label>
              <label>Model<input value={draft.model} onChange={ev => setDraft({ ...draft, model: ev.target.value })} /></label>
              <label>Feature<input value={draft.feature} onChange={ev => setDraft({ ...draft, feature: ev.target.value })} /></label>
              {numField('Calls', draft.calls, n => setDraft({ ...draft, calls: n }))}
              {numField('Input tokens', draft.inputTokens, n => setDraft({ ...draft, inputTokens: n }))}
              {numField('Cached tokens', draft.cachedTokens, n => setDraft({ ...draft, cachedTokens: n }))}
              {numField('Cache-creation tokens', draft.cacheCreationTokens || 0, n => setDraft({ ...draft, cacheCreationTokens: n }))}
              {numField('Output tokens', draft.outputTokens, n => setDraft({ ...draft, outputTokens: n }))}
              <label>Cached is…<select value={draft.cachedMode || 'subset'} onChange={ev => setDraft({ ...draft, cachedMode: ev.target.value as 'subset' | 'additional' })}>
                <option value="subset">part of input (OpenAI)</option><option value="additional">extra on top (Anthropic)</option></select></label>
            </div>
            <div className="row"><button className="primary" onClick={saveEdit}>Save</button>
              <button onClick={() => { setEditId(null); setDraft(null) }}>Cancel</button></div></div>
          return <div className="urow" key={r.id}>
            <div><b>{r.date} · {r.model}</b>{r.sample ? ' · SAMPLE' : ''}
              <small>{r.feature} · {r.calls.toLocaleString()} calls · in {r.inputTokens.toLocaleString()} · cached {r.cachedTokens.toLocaleString()} ({(r.cachedMode || 'subset') === 'additional' ? 'extra on top' : 'part of input'}){(r.cacheCreationTokens || 0) > 0 ? ` · cache-write ${r.cacheCreationTokens!.toLocaleString()}` : ''} · out {r.outputTokens.toLocaleString()} · cost {c == null ? 'unknown' : money(c)}</small></div>
            <div className="row"><button onClick={() => { setEditId(r.id); setDraft({ ...r }) }}>Edit</button>
              <button onClick={() => { setRows(deleteRow(rows, r.id)); setMsg('Row deleted.') }}>Delete</button></div></div>
        })}</div></section>
    </>}

    {tab === 'Switch' && <section className="panel"><h2>What if we switched model?</h2><p>Same real token counts from your import, repriced (cached-token shape preserved). Quality is not measured — cheaper is not automatically equal.{s.sampleOnly ? ' Currently repricing SAMPLE rows.' : ''}</p>
      <div className="row"><label>From <select value={from} onChange={ev => setFrom(ev.target.value)}>{prices.map(p => <option key={p.model}>{p.model}</option>)}</select></label>
        <label>To <select value={to} onChange={ev => setTo(ev.target.value)}>{prices.map(p => <option key={p.model}>{p.model}</option>)}</select></label></div>
      {sw ? <p className="big">{sw.rows} row(s): {money(sw.current)} → {money(sw.switched)} · {sw.saving >= 0 ? `saves ${money(sw.saving)} (${sw.pct.toFixed(1)}%)` : `costs ${money(-sw.saving)} more`}</p> : <p>Unknown target price.</p>}</section>}

    {tab === 'Estimate' && <section className="panel"><h2>Pre-run estimator — before you spend quota</h2>
      <div className="form">{(['calls', 'inPer', 'outPer', 'cachedPct'] as const).map(k => <label key={k}>{k === 'inPer' ? 'Input tokens / call' : k === 'outPer' ? 'Output tokens / call' : k === 'cachedPct' ? 'Cached % of input' : 'Calls'}<input type="number" min="0" value={est[k]} onChange={ev => setEst({ ...est, [k]: Number(ev.target.value) })} /></label>)}
        <label>Model<select value={est.model} onChange={ev => setEst({ ...est, model: ev.target.value })}>{prices.map(p => <option key={p.model}>{p.model}</option>)}</select></label></div>
      {e ? <p className="big">{e.calls.toLocaleString()} calls ≈ {(e.inputTokens / 1e6).toFixed(2)}M in + {(e.outputTokens / 1e6).toFixed(2)}M out ≈ <b>{money(e.cost)}</b></p> : <p>Check numbers/model.</p>}
      <p>Estimate only, at the current rate — actual tokens depend on your prompts. Set a hard cap in your provider console too.</p></section>}

    {tab === 'Prices' && <section className="panel"><h2>Prices — dated, editable, $ per 1M tokens</h2>
      <p>{prov
        ? <>Live table: OpenRouter list prices checked <b>{prov.checkedAt}</b> ({prov.count} models) from <a href={safeUrl(prov.source)} target="_blank" rel="noreferrer">{prov.source}</a>. Entries OpenRouter did not cover keep their own as-of dates below.</>
        : <>Shipped dated table, as of {shippedAsOf.join(' … ')} — <b>not live</b>. Stale prices are flagged, never shown as current.</>}</p>
      <div className="row">
        <button className="primary" disabled={fetching} onClick={checkLive}>{fetching ? 'Checking OpenRouter…' : 'Check OpenRouter live prices (no key)'}</button>
        {pendingLive && <><button className="primary" onClick={applyLive}>Apply refresh ({pendingLive.updated} update, {pendingLive.added} add)</button>
          <button onClick={() => setPendingLive(null)}>Discard</button></>}
        <input placeholder="Search models…" value={priceQuery} onChange={ev => setPriceQuery(ev.target.value)} />
      </div>
      <p className="small">Applying overwrites rates for models OpenRouter lists (matched by id), adds its other models, and keeps unmatched prices plus date-aware prior rates (e.g. the Gemini 3.8 Flash promo through 2026-12-31). A failed check changes nothing and says so. Edit any rate by hand and its date updates to today.</p>
      <p className="small">Showing {shownPrices.length} of {prices.length} price row(s){priceQuery ? ` matching “${priceQuery}”` : ''}.</p>
      <div className="table">{shownPrices.map(p => {
        const i = prices.indexOf(p)
        return <div className="prow" key={p.model}><div><b>{p.model}</b><small>{p.provider} · as of {p.asOf}{(Date.now() - Date.parse(p.asOf)) / 864e5 > 60 ? ' · ⚠ stale' : ''} · {safeUrl(p.source) !== '#' ? <a href={safeUrl(p.source)} target="_blank" rel="noreferrer">source</a> : 'user-edited'}{p.note ? ` · ${p.note}` : ''}{p.prior ? ` · prior through ${p.prior.until}: $${p.prior.input}/$${p.prior.output}` : ''}</small></div>
          {(['input', 'cached', 'cacheWrite', 'output'] as const).map(k => <label key={k}>{k === 'cacheWrite' ? 'cache-write' : k}<input type="number" step="0.001" min="0" value={p[k] ?? ''} placeholder={k === 'cached' || k === 'cacheWrite' ? '—' : ''} onChange={ev => setPrices(prices.map((x, j) => j === i ? { ...x, [k]: ev.target.value === '' ? undefined : Number(ev.target.value), asOf: today(), source: '#', note: 'User-edited rate' } : x))} /></label>)}</div>
      })}</div>
      <AddPrice onAdd={p => {
        if (prices.some(x => x.model.toLowerCase() === p.model.toLowerCase())) { setMsg(`${p.model} already has a price — edit its row instead.`); return }
        setPrices([...prices, p]); setMsg(`Price added for ${p.model}.`)
      }} />
      <button onClick={() => { setPrices(PRICES); setSettings({ ...settings, priceProvenance: null }); setMsg('Shipped dated prices restored (not live).') }}>Restore shipped prices</button></section>}
    <footer>ModelMeter v0.2.0 · local-first, no login, zero LLM calls · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </main>
}
function AddPrice({ onAdd }: { onAdd: (p: Price) => void }) {
  const [m, setM] = useState(''); const [i, setI] = useState(0); const [o, setO] = useState(0)
  return <div className="row"><input placeholder="new-model-id" value={m} onChange={ev => setM(ev.target.value)} /><input type="number" placeholder="input $" value={i || ''} onChange={ev => setI(Number(ev.target.value))} /><input type="number" placeholder="output $" value={o || ''} onChange={ev => setO(Number(ev.target.value))} /><button disabled={!m.trim() || i < 0 || o < 0} onClick={() => { onAdd({ model: m.trim(), provider: 'Custom', input: i, output: o, asOf: today(), source: '#' }); setM('') }}>Add price</button></div>
}
