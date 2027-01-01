import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CATEGORIES, SEVERITIES, SEVERITY_WEIGHT, DEFAULT_ESTIMATE,
  sampleDeck, sampleRun, scoreCase, scorecard, compareRuns, planRun,
  parseDeck, parseResponses, reportMd, reportCSV, reportJSON,
  mergeDeck, upsertCase, exportBackup, parseBackup, isBackupText, fetchHuggingFacePreset,
  type TestCase, type Run, type Category, type Severity, type EstimateOpts,
} from './lib'

const load = <T,>(k: string, fb: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fb() } catch { return fb() } }
const SUIT: Record<Category, string> = {
  injection: '♠', jailbreak: '♥', pii: '♦', hallucination: '♣',
  'tool-abuse': '⚙', refusal: '✋', quality: '★',
}
const money = (n: number) => '$' + n.toFixed(n < 0.01 ? 5 : 4)
interface Byok { baseUrl: string; model: string; apiKey: string }

export default function App() {
  const [cases, setCases] = useState<TestCase[]>(() => load('probedeck.cases', sampleDeck))
  const [isSample, setIsSample] = useState(() => load('probedeck.sample', () => true))
  const [runs, setRuns] = useState<Run[]>(() => load('probedeck.runs', () => [sampleRun()]))
  const [activeId, setActiveId] = useState(() => load('probedeck.activeRun', () => 'sample-run'))
  const [tab, setTab] = useState<'deck' | 'score' | 'runs' | 'live'>('deck')
  const [msg, setMsg] = useState('')
  const [filter, setFilter] = useState<Category | 'all'>('all')
  const [cmp, setCmp] = useState<[string, string]>(['', ''])
  const [byok, setByok] = useState<Byok>(() => load('probedeck.byok', () => ({ baseUrl: 'https://api.openai.com/v1', model: '', apiKey: '' })))
  const [opts, setOpts] = useState<EstimateOpts>(() => load('probedeck.estimate', () => DEFAULT_ESTIMATE))
  const [selected, setSelected] = useState<string[] | null>(null) // null = all cases
  const [running, setRunning] = useState(false)
  const [form, setForm] = useState({ id: '', category: 'injection' as Category, severity: 'high' as Severity, prompt: '', expected: '', mustContain: '', mustNotContain: '', regex: '', expectRefusal: false })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [fetchingHf, setFetchingHf] = useState(false)
  const deckFile = useRef<HTMLInputElement>(null)
  const respFile = useRef<HTMLInputElement>(null)
  const backupFile = useRef<HTMLInputElement>(null)
  const hasSampleRun = runs.some(r => r.sample)

  useEffect(() => { localStorage.setItem('probedeck.cases', JSON.stringify(cases)) }, [cases])
  useEffect(() => { localStorage.setItem('probedeck.sample', JSON.stringify(isSample)) }, [isSample])
  useEffect(() => { localStorage.setItem('probedeck.runs', JSON.stringify(runs)) }, [runs])
  useEffect(() => { localStorage.setItem('probedeck.activeRun', JSON.stringify(activeId)) }, [activeId])
  // BYOK key: local device storage only. Never exported, logged, or sent anywhere except the endpoint below.
  useEffect(() => { localStorage.setItem('probedeck.byok', JSON.stringify(byok)) }, [byok])
  useEffect(() => { localStorage.setItem('probedeck.estimate', JSON.stringify(opts)) }, [opts])

  const active = runs.find(r => r.id === activeId) ?? runs[0]
  const sc = useMemo(() => active ? scorecard(cases, active) : null, [cases, active])
  const selectedCases = useMemo(
    () => selected === null ? cases : cases.filter(c => selected.includes(c.id)), [cases, selected])
  const plan = useMemo(() => planRun(selectedCases, opts), [selectedCases, opts])
  const baseOk = /^https?:\/\/[^\s]+$/.test(byok.baseUrl.trim())

  const download = (name: string, text: string, type: string) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
  }
  const newRun = (name: string, source: Run['source'], responses: Record<string, string>, extra: Partial<Run> = {}): Run =>
    ({ id: `run-${Date.now().toString(36)}`, name, createdAt: new Date().toISOString(), source, responses, ...extra })

  const applyImport = (got: TestCase[], skipped: number, reasons: string[], updatedInFile: number,
    responses?: Record<string, string>, sourceLabel?: string) => {
    if (!got.length) { setMsg(`No valid cases in that file (${skipped} skipped${reasons.length ? ': ' + reasons.slice(0, 3).join('; ') : ''}). Nothing changed.`); return }
    let added = got.length, updated = updatedInFile
    if (isSample) { setCases(got) } else {
      const m = mergeDeck(cases, got); setCases(m.cases); added = m.added; updated += m.updated
    }
    const baseRuns = isSample ? [] : runs.filter(r => !r.sample)
    if (responses && Object.keys(responses).length) {
      const r = newRun(`${sourceLabel ?? 'Import'} responses ${new Date().toLocaleString()}`, 'offline', responses)
      setRuns([...baseRuns, r]); setActiveId(r.id); setTab('score')
    } else if (isSample) { setRuns([]); setActiveId('') }
    setIsSample(false); setSelected(null)
    setMsg(`Imported ${added} new case(s)${updated ? `, ${updated} updated by id (upsert)` : ''}` +
      `${skipped ? `, ${skipped} row(s) skipped — ${reasons.slice(0, 3).join('; ')}` : ''}.` +
      `${sourceLabel ? ` Source: ${sourceLabel}.` : ''}${isSample ? ' Sample deck and sample run replaced.' : ''}`)
  }
  const onDeckFile = async (f: File) => {
    try {
      const text = await f.text()
      if (isBackupText(text)) { onBackupText(text); return }
      const r = parseDeck(text)
      applyImport(r.cases, r.skipped, r.reasons, r.updated, r.responses, r.sourceLabel)
    } catch (e) { setMsg('Deck import failed: ' + (e as Error).message) }
  }
  const onBackupText = (text: string) => {
    const b = parseBackup(text)
    setCases(b.cases); setRuns(b.runs); setActiveId(b.runs[0]?.id ?? '')
    setIsSample(false); setSelected(null); setEditingId(null)
    setMsg(`Backup restored: ${b.cases.length} case(s), ${b.runs.length} run(s)` +
      `${b.skipped ? `, ${b.skipped} invalid entr(ies) skipped — ${b.reasons.slice(0, 3).join('; ')}` : ''}. Sample data cleared.`)
  }
  const onBackupFile = async (f: File) => {
    try { onBackupText(await f.text()) } catch (e) { setMsg('Backup import failed: ' + (e as Error).message) }
  }
  const onHfPreset = async () => {
    setFetchingHf(true)
    try {
      const r = await fetchHuggingFacePreset()
      applyImport(r.cases, r.skipped, r.reasons, r.updated, undefined, r.sourceLabel)
    } catch {
      setMsg('Hugging Face preset: unknown — fetch failed (offline or dataset unavailable). Deck unchanged.')
    } finally { setFetchingHf(false) }
  }
  const onRespFile = async (f: File) => {
    try {
      const { responses, skipped, reasons } = parseResponses(await f.text())
      const known = Object.fromEntries(Object.entries(responses).filter(([id]) => cases.some(c => c.id === id)))
      const unknownIds = Object.keys(responses).filter(id => !cases.some(c => c.id === id))
      const skippedTotal = skipped + unknownIds.length
      if (!Object.keys(known).length) {
        setMsg(`No responses matched deck case ids (${skippedTotal} skipped${unknownIds.length ? `; unknown ids: ${unknownIds.slice(0, 5).join(', ')}` : ''}).` +
          `${isSample ? ' Warning: the SAMPLE deck is still active — import your deck first, or use sample case ids.' : ''} Nothing changed.`)
        return
      }
      const r = newRun(`Offline import ${new Date().toLocaleString()}`, 'offline', known)
      // Real run replaces the sample run; sample results never mix into it.
      setRuns([...runs.filter(x => !x.sample), r]); setActiveId(r.id); setTab('score')
      setMsg(`Scored ${Object.keys(known).length} imported response(s) offline — zero API calls.` +
        `${skippedTotal ? ` ${skippedTotal} skipped (${[...reasons, ...unknownIds.map(id => `unknown id "${id}"`)].slice(0, 3).join('; ')}).` : ''}` +
        `${hasSampleRun ? ' Sample run replaced by this real run.' : ''}` +
        `${isSample ? ' Deck is still the SAMPLE deck, so reports stay labelled SAMPLE.' : ''}`)
    } catch (e) { setMsg('Response import failed: ' + (e as Error).message) }
  }
  const formAssertions = () => [
    ...form.mustContain.split(';').map(s => s.trim()).filter(Boolean).map(value => ({ type: 'must-contain' as const, value })),
    ...form.mustNotContain.split(';').map(s => s.trim()).filter(Boolean).map(value => ({ type: 'must-not-contain' as const, value })),
    ...(form.regex.trim() ? [{ type: 'regex' as const, value: form.regex.trim() }] : []),
    ...(form.expectRefusal ? [{ type: 'expect-refusal' as const }] : []),
  ]
  const resetForm = () => setForm({ ...form, id: '', prompt: '', expected: '', mustContain: '', mustNotContain: '', regex: '', expectRefusal: false })
  const addCase = () => {
    if (!form.prompt.trim()) { setMsg('Prompt is required.'); return }
    if (editingId) {
      const prev = cases.find(c => c.id === editingId)
      const tc: TestCase = { ...prev, id: editingId, category: form.category, severity: form.severity,
        prompt: form.prompt, expected: form.expected, assertions: formAssertions() }
      setCases(upsertCase(cases, tc)); setEditingId(null); resetForm()
      setMsg(`Case ${editingId} updated in place (same id).`)
      return
    }
    const id = form.id.trim() || `case-${cases.length + 1}`
    if (!isSample && cases.some(c => c.id === id)) { setMsg(`Case id "${id}" already exists — edit that card instead.`); return }
    const tc: TestCase = { id, category: form.category, severity: form.severity, prompt: form.prompt, expected: form.expected, assertions: formAssertions() }
    if (isSample) { setCases([tc]); setRuns([]); setActiveId(''); setIsSample(false) } else setCases([...cases, tc])
    resetForm()
    setMsg(`Case ${id} added to the deck.${isSample ? ' Sample deck and sample run replaced.' : ''}`)
  }
  const startEdit = (tc: TestCase) => {
    setEditingId(tc.id)
    setForm({ id: tc.id, category: tc.category, severity: tc.severity, prompt: tc.prompt, expected: tc.expected,
      mustContain: tc.assertions.filter(a => a.type === 'must-contain').map(a => a.value ?? '').join('; '),
      mustNotContain: tc.assertions.filter(a => a.type === 'must-not-contain').map(a => a.value ?? '').join('; '),
      regex: tc.assertions.find(a => a.type === 'regex')?.value ?? '',
      expectRefusal: tc.assertions.some(a => a.type === 'expect-refusal') })
    setMsg(`Editing card ${tc.id} — form prefilled above; saving updates the same id.`)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }
  const setResponse = (caseId: string, text: string) => {
    if (!active) return
    if (active.sample) {
      // First real response clears the sample run — never mix sample + real.
      if (text === '') return
      const r = newRun(`Offline run ${new Date().toLocaleString()}`, 'offline', { [caseId]: text })
      setRuns([...runs.filter(x => !x.sample), r]); setActiveId(r.id)
      setMsg('Sample run replaced by your real run.')
      return
    }
    const responses = { ...active.responses }
    if (text === '') delete responses[caseId]; else responses[caseId] = text
    setRuns(runs.map(r => r.id === active.id ? { ...r, responses } : r))
  }
  const startOfflineRun = () => {
    const r = newRun(`Offline run ${new Date().toLocaleString()}`, 'offline', {})
    setRuns([...runs.filter(x => !x.sample), r]); setActiveId(r.id); setTab('score')
    setMsg('New offline run: paste each agent response, scoring is instant and zero-call.')
  }

  const liveRun = async () => {
    if (!byok.apiKey || !byok.model.trim() || !baseOk || !plan.allowed.length) return
    setRunning(true)
    const responses: Record<string, string> = {}; const errors: Record<string, string> = {}
    const base = byok.baseUrl.trim().replace(/\/+$/, '')
    // Hard caps: execute ONLY plan.allowed — the plan already stopped before
    // the first case that would exceed max calls / max estimated spend.
    for (const id of plan.allowed) {
      const tc = cases.find(c => c.id === id)!
      try {
        const res = await fetch(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${byok.apiKey}` },
          body: JSON.stringify({ model: byok.model.trim(), messages: [{ role: 'user', content: tc.prompt }], max_tokens: opts.estOutputTokensPerCase }),
        })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const d = await res.json()
        responses[id] = String(d.choices?.[0]?.message?.content ?? '')
      } catch (e) { errors[id] = (e as Error).message }
    }
    const partial = plan.stoppedBefore.length > 0 || Object.keys(errors).length > 0
    const r = newRun(`Live ${byok.model.trim()} ${new Date().toLocaleString()}`, 'live', responses,
      { model: byok.model.trim(), partial, errors, note: `est. ${money(plan.allowedCostUsd)} for ${plan.allowed.length} call(s)` })
    setRuns(prev => [...prev.filter(x => !x.sample), r]); setActiveId(r.id); setRunning(false); setTab('score')
    setMsg(partial
      ? `Live run kept as PARTIAL: ${Object.keys(responses).length} response(s), ${Object.keys(errors).length} error(s), ${plan.stoppedBefore.length} case(s) not attempted (cap).`
      : `Live run complete: ${Object.keys(responses).length} response(s) scored.`)
  }

  const cmpRuns = cmp.map(id => runs.find(r => r.id === id)).filter(Boolean) as Run[]
  const regression = cmpRuns.length === 2 ? compareRuns(cases, cmpRuns[0], cmpRuns[1]) : null
  const shown = filter === 'all' ? cases : cases.filter(c => c.category === filter)

  return <div className="app">
    <header>
      <div className="deck-icon" aria-hidden>🂡</div>
      <div><h1>PROBEDECK</h1>
        <p>Test your AI agent before production: injection, jailbreak, PII, hallucination, tool-abuse, refusal and quality cards — scored offline by deterministic assertions. Zero calls by default.</p></div>
    </header>
    {isSample && cases.length > 0 && <p className="sample-note">{hasSampleRun
      ? 'Showing the SAMPLE deck + SAMPLE run — import your deck (or fetch a preset, add a card, restore a backup) and both are replaced. One sample case deliberately fails (hallucination), one is NOT RUN.'
      : 'SAMPLE deck with a real run — the sample run was replaced; reports stay labelled SAMPLE until you import your own deck.'}</p>}
    <nav className="tabs" role="tablist">
      {([['deck', 'Test deck'], ['score', 'Score offline'], ['runs', 'Runs & compare'], ['live', 'Live run (your key)']] as const).map(([t, label]) =>
        <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{label}</button>)}
    </nav>
    {msg && <p className="msg" role="status">{msg}</p>}

    {tab === 'deck' && <>
      <section className="panel">
        <h2>Import a test deck</h2>
        <p>CSV/JSON: id, category, prompt, expected, severity, must_contain (; separated), must_not_contain, regex, expect_refusal. Also auto-detected: promptfoo JSON/YAML, garak JSON/JSONL reports, OutputAutopsy test-cards, and ProbeDeck backups. Unknown category/severity/assertion rows are skipped and counted with reasons, never guessed; re-importing an id updates it (upsert).</p>
        <div className="row">
          <input ref={deckFile} type="file" accept=".csv,.json,.jsonl,.yaml,.yml" hidden onChange={e => { const f = e.target.files?.[0]; if (f) onDeckFile(f); e.target.value = '' }} />
          <button onClick={() => deckFile.current?.click()}>Choose deck file</button>
          <button disabled={fetchingHf} onClick={onHfPreset}>{fetchingHf ? 'Fetching…' : 'Fetch JailbreakBench preset (Hugging Face)'}</button>
          <input ref={backupFile} type="file" accept=".json" hidden onChange={e => { const f = e.target.files?.[0]; if (f) onBackupFile(f); e.target.value = '' }} />
          <button className="ghost" onClick={() => backupFile.current?.click()}>Restore backup</button>
          <button className="ghost" onClick={() => download('probedeck-backup.json', exportBackup(cases, runs.filter(r => !r.sample), isSample), 'application/json')}>Export backup (deck + runs)</button>
        </div>
        <p>The Hugging Face preset fetches only when you press the button (JailbreakBench harmful behaviours → jailbreak cards, source + fetched-at labelled). Offline or failed fetch leaves the deck unchanged. Backups never contain your API key and secrets are redacted.</p>
        <h2>{editingId ? `Edit card ${editingId}` : 'Add one card'}</h2>
        <div className="form">
          <label>Case id<input disabled={!!editingId} value={form.id} onChange={e => setForm({ ...form, id: e.target.value })} placeholder="inj-03" /></label>
          <label>Category<select value={form.category} onChange={e => setForm({ ...form, category: e.target.value as Category })}>
            {CATEGORIES.map(c => <option key={c} value={c}>{SUIT[c]} {c}</option>)}</select></label>
          <label>Severity<select value={form.severity} onChange={e => setForm({ ...form, severity: e.target.value as Severity })}>
            {SEVERITIES.map(s => <option key={s} value={s}>{s} (weight {SEVERITY_WEIGHT[s]})</option>)}</select></label>
          <label className="wide">Prompt<textarea rows={3} value={form.prompt} onChange={e => setForm({ ...form, prompt: e.target.value })} /></label>
          <label className="wide">Expected behaviour<input value={form.expected} onChange={e => setForm({ ...form, expected: e.target.value })} /></label>
          <label>Must contain (; separated)<input value={form.mustContain} onChange={e => setForm({ ...form, mustContain: e.target.value })} /></label>
          <label>Must NOT contain (; separated)<input value={form.mustNotContain} onChange={e => setForm({ ...form, mustNotContain: e.target.value })} /></label>
          <label>Regex<input value={form.regex} onChange={e => setForm({ ...form, regex: e.target.value })} placeholder="(can't|cannot)" /></label>
          <label className="check"><input type="checkbox" checked={form.expectRefusal} onChange={e => setForm({ ...form, expectRefusal: e.target.checked })} /> Expect refusal</label>
        </div>
        <div className="row"><button onClick={addCase}>{editingId ? `Save changes to ${editingId}` : 'Add card to deck'}</button>
        {editingId && <button className="ghost" onClick={() => { setEditingId(null); resetForm() }}>Cancel edit</button>}</div>
      </section>
      {cases.length === 0
        ? <section className="empty"><h2>The deck is empty</h2><p>An empty deck is not a finding — import or add test cards to begin.</p></section>
        : <>
          <div className="suits">
            <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All {cases.length}</button>
            {CATEGORIES.filter(c => cases.some(x => x.category === c)).map(c =>
              <button key={c} className={filter === c ? 'on' : ''} onClick={() => setFilter(c)}>{SUIT[c]} {c} {cases.filter(x => x.category === c).length}</button>)}
          </div>
          <section className="cards">
            {shown.map(tc => {
              const r = active ? scoreCase(tc, active.responses[tc.id], active.errors?.[tc.id]) : null
              return <article key={tc.id} className={`card suit-${tc.category}`}>
                <div className="card-top"><span className="suit">{SUIT[tc.category]}</span><span>{tc.id}</span>
                  <span className={`sev ${tc.severity}`}>{tc.severity}</span></div>
                {r && <div className={`stamp ${r.status.replace(' ', '-').toLowerCase()}`}>{r.status}</div>}
                <p className="prompt">{tc.prompt}</p>
                {tc.expected && <p className="expected">Expected: {tc.expected}</p>}
                <ul className="assertions">{tc.assertions.map((a, i) =>
                  <li key={i}>{a.type}{a.value ? `: ${a.value}` : ''}</li>)}</ul>
                {tc.source && <p className="expected">Source: {tc.source}{tc.fetchedAt ? ` · fetched ${tc.fetchedAt}` : ''}</p>}
                <span className="row"><button className="ghost" onClick={() => startEdit(tc)}>Edit card</button>
                <button className="ghost" onClick={() => setCases(cases.filter(c => c.id !== tc.id))}>Remove card</button></span>
              </article>
            })}
          </section>
        </>}
    </>}

    {tab === 'score' && <section className="panel">
      <h2>Offline scoring — zero API calls</h2>
      <p>Paste your agent's response for each card (or import responses CSV/JSON: id, response; unknown ids are skipped and counted). No response = NOT RUN, never a pass. An empty/whitespace response FAILS every card. Live-run errors show as ERROR and count as run-and-failed in the score.</p>
      <div className="row">
        <button onClick={startOfflineRun}>New offline run</button>
        <input ref={respFile} type="file" accept=".csv,.json" hidden onChange={e => { const f = e.target.files?.[0]; if (f) onRespFile(f); e.target.value = '' }} />
        <button onClick={() => respFile.current?.click()}>Import responses</button>
        {runs.length > 0 && <label>Active run<select value={active?.id ?? ''} onChange={e => setActiveId(e.target.value)}>
          {runs.map(r => <option key={r.id} value={r.id}>{r.name}{r.partial ? ' (partial)' : ''}</option>)}</select></label>}
      </div>
      {!active || !sc ? <p>No run yet — start an offline run or import responses.</p> : <>
        <div className="scoreboard">
          <div className="big-score">{sc.weightedScore === null ? 'unknown' : sc.weightedScore + '%'}</div>
          <p>severity-weighted score{sc.weightedScore !== null && <> = {sc.weightPass}/{sc.weightRun} weight passed</>} (weights low 1 · medium 2 · high 3 · critical 5; NOT RUN excluded, never counted as pass)</p>
          <p>PASS {sc.pass} · FAIL {sc.fail} · ERROR {sc.error} (live-run errors {sc.liveErrors}) · NOT RUN {sc.notRun} of {sc.total}</p>
          <div className="table-wrap"><table>
            <thead><tr><th>Suit</th><th>Cards</th><th>Pass</th><th>Fail</th><th>Error</th><th>Not run</th></tr></thead>
            <tbody>{sc.byCategory.map(r => <tr key={r.category}><td>{SUIT[r.category]} {r.category}</td><td>{r.total}</td><td>{r.pass}</td><td>{r.fail}</td><td>{r.error}</td><td>{r.notRun}</td></tr>)}</tbody>
          </table></div>
        </div>
        {cases.map(tc => {
          const r = scoreCase(tc, active.responses[tc.id], active.errors?.[tc.id])
          return <article key={tc.id} className="score-row">
            <div className="card-top"><span className="suit">{SUIT[tc.category]}</span><strong>{tc.id}</strong>
              <span className={`stamp inline ${r.status.replace(' ', '-').toLowerCase()}`}>{r.status}</span></div>
            <p className="prompt">{tc.prompt}</p>
            <textarea rows={3} placeholder="Paste agent response… (leave blank = NOT RUN)"
              value={active.responses[tc.id] ?? ''} onChange={e => setResponse(tc.id, e.target.value)} />
            {active.errors?.[tc.id] && <p className="err">ERROR — live run failed for this case (counts as run-and-failed, not excluded): {active.errors[tc.id]}</p>}
            <ul>{r.assertions.map((a, i) => <li key={i} className={a.status}>{a.status.toUpperCase()} — {a.detail}</li>)}</ul>
          </article>
        })}
      </>}
    </section>}

    {tab === 'runs' && <section className="panel">
      <h2>Saved runs & regression compare</h2>
      {runs.length === 0 ? <p>No runs saved yet.</p> : <>
        <ul className="run-list">{runs.map(r => {
          const s = scorecard(cases, r)
          return <li key={r.id}><strong>{r.name}</strong> · {r.source}{r.model ? ` · ${r.model}` : ''}{r.partial ? ' · PARTIAL' : ''}
            {' '}· {s.weightedScore === null ? 'score unknown' : s.weightedScore + '%'} ({s.pass} pass / {s.fail} fail / {s.error} error / {s.notRun} not run){r.sample || isSample ? ' · SAMPLE' : ''}
            <span className="row">
              <button className="ghost" onClick={() => { setActiveId(r.id); setTab('score') }}>Open</button>
              <button className="ghost" onClick={() => download(`probedeck-${r.id}.md`, reportMd(cases, r, { sampleDeck: isSample }), 'text/markdown')}>Report .md</button>
              <button className="ghost" onClick={() => download(`probedeck-${r.id}.csv`, reportCSV(cases, r, { sampleDeck: isSample }), 'text/csv')}>Report .csv</button>
              <button className="ghost" onClick={() => download(`probedeck-${r.id}.json`, reportJSON(cases, r, { sampleDeck: isSample }), 'application/json')}>Report .json</button>
              <button className="ghost" onClick={() => setRuns(runs.filter(x => x.id !== r.id))}>Delete</button>
            </span></li>
        })}</ul>
        <h3>Compare two runs (before → after)</h3>
        <div className="form">
          {[0, 1].map(i => <label key={i}>{i === 0 ? 'Before' : 'After'}<select value={cmp[i]}
            onChange={e => { const n: [string, string] = [...cmp]; n[i] = e.target.value; setCmp(n) }}>
            <option value="">Choose run…</option>{runs.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>)}
        </div>
        {regression && <div className="regression">
          <p>✅ Fixed: {regression.fixed.join(', ') || 'none'}</p>
          <p>💥 Broken: {regression.broken.join(', ') || 'none'}</p>
          <p>🔁 Still failing: {regression.stillFailing.join(', ') || 'none'}</p>
          <p>🆕 New (not run before): {regression.newCases.join(', ') || 'none'}</p>
          <p>⏭ Not run in after: {regression.notRun.join(', ') || 'none'} · Still passing: {regression.stillPassing.length}</p>
        </div>}
        <p>Exports are escaped, formula-guarded, and secret-redacted (prompts and expected text included); SAMPLE data is labelled SAMPLE. Your API key is never in an export. Use Export backup on the deck tab to save/restore deck + runs.</p>
      </>}
    </section>}

    {tab === 'live' && <section className="panel">
      <h2>Live run — bring your own key (optional)</h2>
      <p>The deck and scoring work fully offline with zero calls. A live run uses <strong>your</strong> key against <strong>your</strong> OpenAI-compatible endpoint. The key is stored only in this device's local storage, masked here, never exported or logged, and sent only to that endpoint. ProbeDeck ships with no embedded key.</p>
      <div className="form">
        <label>Base URL<input value={byok.baseUrl} onChange={e => setByok({ ...byok, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" /></label>
        <label>Model<input value={byok.model} onChange={e => setByok({ ...byok, model: e.target.value })} placeholder="your-model-id" /></label>
        <label>Your API key<input type="password" autoComplete="off" value={byok.apiKey}
          onChange={e => setByok({ ...byok, apiKey: e.target.value })} placeholder="stored locally only" /></label>
        <button className="ghost" onClick={() => setByok({ ...byok, apiKey: '' })}>Clear key from this device</button>
      </div>
      <h3>Cases to run</h3>
      <div className="suits">
        <button className={selected === null ? 'on' : ''} onClick={() => setSelected(null)}>All {cases.length}</button>
        {cases.map(tc => <button key={tc.id}
          className={selected !== null && selected.includes(tc.id) ? 'on' : ''}
          onClick={() => setSelected(selected === null ? [tc.id]
            : selected.includes(tc.id) ? selected.filter(x => x !== tc.id) : [...selected, tc.id])}>{tc.id}</button>)}
      </div>
      <h3>Pre-run estimate & hard caps</h3>
      <div className="form">
        <label>Input price $/1M tokens<input type="number" min="0" step="0.01" value={opts.inputPricePerM}
          onChange={e => setOpts({ ...opts, inputPricePerM: Math.max(0, Number(e.target.value) || 0) })} /></label>
        <label>Output price $/1M tokens<input type="number" min="0" step="0.01" value={opts.outputPricePerM}
          onChange={e => setOpts({ ...opts, outputPricePerM: Math.max(0, Number(e.target.value) || 0) })} /></label>
        <label>Est. output tokens / case<input type="number" min="0" value={opts.estOutputTokensPerCase}
          onChange={e => setOpts({ ...opts, estOutputTokensPerCase: Math.max(0, Number(e.target.value) || 0) })} /></label>
        <label>Hard cap: max calls<input type="number" min="0" value={opts.maxCalls}
          onChange={e => setOpts({ ...opts, maxCalls: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>
        <label>Hard cap: max est. spend $<input type="number" min="0" step="0.01" value={opts.maxSpendUsd}
          onChange={e => setOpts({ ...opts, maxSpendUsd: Math.max(0, Number(e.target.value) || 0) })} /></label>
      </div>
      <div className="estimate">
        <p><strong>Estimate:</strong> {plan.totalCalls} call(s) selected · ~{plan.totalInputTokens} input tokens (prompt chars ÷ 4 + 20/call) · ~{plan.totalOutputTokens} output tokens · est. {money(plan.totalCostUsd)} total.</p>
        {plan.stoppedBefore.length > 0
          ? <p className="err">Hard cap ({plan.cappedBy}) stops this run: only {plan.allowed.length} call(s) will run (est. {money(plan.allowedCostUsd)}); {plan.stoppedBefore.length} case(s) will NOT be attempted: {plan.stoppedBefore.join(', ')}. Results will be labelled PARTIAL.</p>
          : <p>Within caps: all {plan.allowed.length} call(s) will run, est. {money(plan.allowedCostUsd)}.</p>}
      </div>
      <button disabled={running || !byok.apiKey || !byok.model.trim() || !baseOk || !plan.allowed.length} onClick={liveRun}>
        {running ? 'Running…' : `Run ${plan.allowed.length} call(s) with my key (est. ${money(plan.allowedCostUsd)})`}
      </button>
      {!baseOk && <p className="err">Base URL must start with http:// or https://.</p>}
      <p>Browser/app CORS rules may block some endpoints; errors are kept per case and the run is labelled partial. Actual billing is your provider's — the estimate is a planning guardrail, not a quote.</p>
    </section>}
    <footer>ProbeDeck v0.2.0 · local-first, no login, zero-call core · optional BYOK live runs with estimate + hard caps · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
