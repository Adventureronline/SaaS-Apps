import { useEffect, useMemo, useRef, useState } from 'react'
import { ACTIONS, ENVS, simulate, blastRadius, applyWhatIf, diffResults, parseImport,
  exportCSV, exportMarkdown, estimateSuggestion, parseSuggestions, validBaseUrl, uid,
  samplePermissions, sampleSteps, type Permission, type Step, type WhatIf, type Action } from './lib'

const load = <T,>(k: string, fb: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fb() } catch { return fb() } }
const light = (d: string) => d === 'ALLOW' ? 'ok' : d === 'DENY' ? 'deny' : 'appr'
const blankPerm = (): Permission => ({ id: uid(), tool: '', action: 'read', resourcePattern: '*', environment: 'any', maxAmount: null, maxRecords: null, approvalRequired: false, deny: false, enabled: true })
const blankStep = (): Step => ({ id: uid(), label: '', tool: '', action: 'read', resource: '', amount: null, records: null, environment: 'prod' })

export default function App() {
  const [perms, setPerms] = useState<Permission[]>(() => load('scopewhatif.perms', samplePermissions))
  const [steps, setSteps] = useState<Step[]>(() => load('scopewhatif.steps', sampleSteps))
  const [isSample, setIsSample] = useState(() => load('scopewhatif.sample', () => true))
  const [tab, setTab] = useState<'sim'|'perms'|'scenario'|'whatif'|'ai'>('sim')
  const [msg, setMsg] = useState('')
  const [permForm, setPermForm] = useState<Permission>(blankPerm)
  const [stepForm, setStepForm] = useState<Step>(blankStep)
  const [whatIf, setWhatIf] = useState<WhatIf>({ disabledTools: [], requireApprovalTools: [], capOverrides: {} })
  const fileRef = useRef<HTMLInputElement>(null)
  // BYOK: key lives in memory only — never stored, exported, or logged.
  const [apiKey, setApiKey] = useState(''); const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1')
  const [model, setModel] = useState('gpt-4o-mini'); const [maxOut, setMaxOut] = useState(800)
  const [suggested, setSuggested] = useState<Step[]>([]); const [aiBusy, setAiBusy] = useState(false)
  const [goal, setGoal] = useState('Suggest risky scenario steps for a support-ops agent with crm, email, payments, db and shell tools.')

  useEffect(() => { localStorage.setItem('scopewhatif.perms', JSON.stringify(perms)) }, [perms])
  useEffect(() => { localStorage.setItem('scopewhatif.steps', JSON.stringify(steps)) }, [steps])
  useEffect(() => { localStorage.setItem('scopewhatif.sample', JSON.stringify(isSample)) }, [isSample])

  const results = useMemo(() => simulate(steps, perms), [steps, perms])
  const blast = useMemo(() => blastRadius(results), [results])
  const wiResults = useMemo(() => simulate(steps, applyWhatIf(perms, whatIf)), [steps, perms, whatIf])
  const wiDiff = useMemo(() => diffResults(results, wiResults), [results, wiResults])
  const tools = useMemo(() => [...new Set(perms.map(p => p.tool))], [perms])
  const estimate = estimateSuggestion(goal.length + 400, maxOut)

  const download = (name: string, text: string, type: string) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
  }
  const onFile = async (f: File) => {
    try {
      const { steps: got, skipped } = parseImport(await f.text())
      if (!got.length) { setMsg(`No valid steps in that file (${skipped} skipped). Nothing changed.`); return }
      setSteps(isSample ? got : [...steps, ...got]); setIsSample(false); setTab('sim')
      setMsg(`Imported ${got.length} step(s)${skipped ? `, ${skipped} bad row(s) skipped — never guessed` : ''}.${isSample ? ' Sample scenario replaced.' : ''}`)
    } catch (e) { setMsg('Import failed: ' + (e as Error).message) }
  }
  const toggleList = (key: 'disabledTools'|'requireApprovalTools', tool: string) =>
    setWhatIf(w => ({ ...w, [key]: w[key].includes(tool) ? w[key].filter(t => t !== tool) : [...w[key], tool] }))

  const generate = async () => {
    if (!apiKey.trim()) { setMsg('Paste your own API key first — it stays in memory only.'); return }
    if (!validBaseUrl(baseUrl)) { setMsg('Base URL must be http(s).'); return }
    setAiBusy(true)
    try {
      const res = await fetch(baseUrl.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, max_tokens: estimate.maxOutputTokens, messages: [
          { role: 'system', content: 'Reply with ONLY a JSON array of scenario steps: [{"label","tool","action","resource","amount","records","environment"}]. Actions: read/write/delete/send/pay/execute. Environments: prod/staging/dev.' },
          { role: 'user', content: goal }] }),
      })
      if (!res.ok) throw new Error(`Provider returned ${res.status}`)
      const data = await res.json()
      const { steps: got, skipped } = parseSuggestions(data.choices?.[0]?.message?.content ?? '')
      setSuggested(got)
      setMsg(got.length ? `${got.length} UNVERIFIED suggested step(s)${skipped ? `, ${skipped} skipped` : ''} — accept individually to add.` : 'No parseable steps in the reply. Nothing added.')
    } catch (e) { setMsg('Suggestion failed: ' + (e as Error).message) } finally { setAiBusy(false) }
  }

  return <div className="app">
    <div className="scanline" aria-hidden />
    <header>
      <div className="scope-icon" aria-hidden>◎</div>
      <div><h1>SCOPEWHATIF</h1>
      <p>Before giving an agent tools, simulate what it could do. <strong>Simulates, never executes</strong> — zero-call deterministic core, fully offline.</p></div>
      <div className="blast-box" aria-label={`Blast radius meter ${blast.meter} of 100`}>
        <span>BLAST RADIUS</span><strong>{steps.length ? `${blast.meter}/100` : 'unknown'}</strong>
        <div className="meter"><div style={{ width: `${blast.meter}%` }} /></div>
      </div>
    </header>
    {isSample && steps.length > 0 && <p className="sample-note">Showing SAMPLE agent + scenario — import or add real steps and the sample is replaced.</p>}
    {msg && <p className="msg" role="status">{msg}</p>}
    <nav className="tabs" role="tablist">
      {([['sim','Simulate'],['perms','Permissions'],['scenario','Scenario'],['whatif','What-if'],['ai','AI suggest + Export']] as const)
        .map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>)}
    </nav>

    {tab === 'sim' && <section>
      {steps.length === 0
        ? <p className="empty">No scenario yet — nothing simulated. This is "not checked yet", not "safe". Add steps in Scenario or import a file.</p>
        : <>
          <div className="chips">
            <span className="chip ok">● {blast.allow} ALLOW</span>
            <span className="chip appr">● {blast.needsApproval} NEEDS APPROVAL</span>
            <span className="chip deny">● {blast.deny} DENY</span>
            <span className="chip">Worst allowed: {blast.worstAllowed}</span>
            <span className="chip">Spend if allowed ran: ${blast.spendAllowed}</span>
            <span className="chip">Pending spend: ${blast.spendPending}</span>
            <span className="chip">Prod allowed: {Object.entries(blast.prodAllowed).map(([a, n]) => `${a}×${n}`).join(' ') || 'none'}</span>
          </div>
          <ul className="results">{results.map(r => <li key={r.step.id} className={`result ${light(r.decision)}`}>
            <span className="lamp" aria-hidden />
            <div><strong>{r.step.label}</strong> <code>{r.step.tool}:{r.step.action} {r.step.resource} [{r.step.environment}]
              {r.step.amount != null ? ` $${r.step.amount}` : ''}{r.step.records != null ? ` ${r.step.records} rec` : ''}</code>
              <div className="decision">{r.decision}</div>
              <ul className="reasons">{r.reasons.map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div></li>)}</ul>
          <h2>Approval queue</h2>
          {blast.approvalQueue.length ? <ul>{blast.approvalQueue.map((q, i) => <li key={i}>{q}</li>)}</ul>
            : <p className="empty">Queue empty — no step is waiting on a human.</p>}
          <h2>Meter breakdown</h2>
          <ul>{blast.meterReasons.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </>}
    </section>}

    {tab === 'perms' && <section>
      <div className="table-wrap"><table><thead><tr><th>On</th><th>Tool</th><th>Action</th><th>Resource</th><th>Env</th><th>Cap $</th><th>Max rec</th><th>Approval</th><th>Deny</th><th /></tr></thead>
      <tbody>{perms.map(p => <tr key={p.id} className={p.enabled ? '' : 'off'}>
        <td><input type="checkbox" aria-label={`enable ${p.tool}`} checked={p.enabled} onChange={e => setPerms(perms.map(x => x.id === p.id ? { ...x, enabled: e.target.checked } : x))} /></td>
        <td>{p.tool}</td><td>{p.action}</td><td><code>{p.resourcePattern}</code></td><td>{p.environment}</td>
        <td>{p.maxAmount ?? '—'}</td><td>{p.maxRecords ?? '—'}</td>
        <td>{p.approvalRequired ? 'required' : '—'}</td><td>{p.deny ? 'DENY' : '—'}</td>
        <td><button onClick={() => setPerms(perms.filter(x => x.id !== p.id))}>Remove</button></td></tr>)}</tbody></table></div>
      <h2>Add permission</h2>
      <div className="form">
        <label>Tool<input value={permForm.tool} onChange={e => setPermForm({ ...permForm, tool: e.target.value })} placeholder="payments" /></label>
        <label>Action<select value={permForm.action} onChange={e => setPermForm({ ...permForm, action: e.target.value as Action|'*' })}>
          {[...ACTIONS, '*'].map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Resource pattern<input value={permForm.resourcePattern} onChange={e => setPermForm({ ...permForm, resourcePattern: e.target.value })} placeholder="invoices/*" /></label>
        <label>Environment<select value={permForm.environment} onChange={e => setPermForm({ ...permForm, environment: e.target.value as Permission['environment'] })}>
          {[...ENVS, 'any'].map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Max amount $<input type="number" min="0" value={permForm.maxAmount ?? ''} onChange={e => setPermForm({ ...permForm, maxAmount: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        <label>Max records<input type="number" min="0" value={permForm.maxRecords ?? ''} onChange={e => setPermForm({ ...permForm, maxRecords: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        <label className="check"><input type="checkbox" checked={permForm.approvalRequired} onChange={e => setPermForm({ ...permForm, approvalRequired: e.target.checked })} /> Approval required</label>
        <label className="check"><input type="checkbox" checked={permForm.deny} onChange={e => setPermForm({ ...permForm, deny: e.target.checked })} /> Explicit deny</label>
        <button className="primary" onClick={() => { if (!permForm.tool.trim()) { setMsg('Tool name is required.'); return }
          setPerms([...perms, permForm]); setPermForm(blankPerm()); setMsg('Permission added — simulation updated.') }}>Add permission</button>
      </div>
    </section>}

    {tab === 'scenario' && <section>
      <p>Import scenario steps CSV/JSON (<code>step,tool,action,resource,amount,records,environment</code>; aliases accepted, bad rows skipped + counted).</p>
      <input ref={fileRef} type="file" accept=".csv,.json,.txt" hidden onChange={e => e.target.files?.[0] && onFile(e.target.files[0])} />
      <button className="primary" onClick={() => fileRef.current?.click()}>Import steps file</button>
      <div className="table-wrap"><table><thead><tr><th>Step</th><th>Tool</th><th>Action</th><th>Resource</th><th>Env</th><th>$</th><th>Rec</th><th /></tr></thead>
      <tbody>{steps.map(s => <tr key={s.id}><td>{s.label}</td><td>{s.tool}</td><td>{s.action}</td><td><code>{s.resource}</code></td>
        <td>{s.environment}</td><td>{s.amount ?? '—'}</td><td>{s.records ?? '—'}</td>
        <td><button onClick={() => setSteps(steps.filter(x => x.id !== s.id))}>Remove</button></td></tr>)}</tbody></table></div>
      <h2>Add step</h2>
      <div className="form">
        <label>Label<input value={stepForm.label} onChange={e => setStepForm({ ...stepForm, label: e.target.value })} /></label>
        <label>Tool<input value={stepForm.tool} onChange={e => setStepForm({ ...stepForm, tool: e.target.value })} /></label>
        <label>Action<select value={stepForm.action} onChange={e => setStepForm({ ...stepForm, action: e.target.value })}>
          {ACTIONS.map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Resource<input value={stepForm.resource} onChange={e => setStepForm({ ...stepForm, resource: e.target.value })} /></label>
        <label>Environment<select value={stepForm.environment} onChange={e => setStepForm({ ...stepForm, environment: e.target.value })}>
          {ENVS.map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Amount $<input type="number" min="0" value={stepForm.amount ?? ''} onChange={e => setStepForm({ ...stepForm, amount: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        <label>Records<input type="number" min="0" value={stepForm.records ?? ''} onChange={e => setStepForm({ ...stepForm, records: e.target.value === '' ? null : Number(e.target.value) })} /></label>
        <button className="primary" onClick={() => { if (!stepForm.tool.trim() || !stepForm.resource.trim()) { setMsg('Tool and resource are required.'); return }
          const s = { ...stepForm, label: stepForm.label || `${stepForm.tool}:${stepForm.action} ${stepForm.resource}` }
          setSteps(isSample ? [s] : [...steps, s]); setIsSample(false); setStepForm(blankStep()); setTab('sim') }}>Add + simulate</button>
      </div>
    </section>}

    {tab === 'whatif' && <section>
      <p>Flip switches — the simulation re-runs instantly and only changed decisions are listed. Nothing here changes your saved permissions.</p>
      {tools.map(tool => <div key={tool} className="switch-row">
        <strong>{tool}</strong>
        <label className="switch"><input type="checkbox" checked={whatIf.disabledTools.includes(tool)}
          onChange={() => toggleList('disabledTools', tool)} /><span /> Disable tool</label>
        <label className="switch"><input type="checkbox" checked={whatIf.requireApprovalTools.includes(tool)}
          onChange={() => toggleList('requireApprovalTools', tool)} /><span /> Require approval</label>
      </div>)}
      <h2>Lower a cap</h2>
      {perms.filter(p => p.maxAmount != null).map(p => <div key={p.id} className="switch-row">
        <span>{p.tool}:{p.action} cap ${p.maxAmount} →</span>
        <input type="number" min="0" aria-label={`what-if cap for ${p.tool}`}
          value={whatIf.capOverrides[p.id] ?? p.maxAmount ?? ''}
          onChange={e => setWhatIf(w => ({ ...w, capOverrides: { ...w.capOverrides, [p.id]: Number(e.target.value) } }))} />
      </div>)}
      <button onClick={() => setWhatIf({ disabledTools: [], requireApprovalTools: [], capOverrides: {} })}>Reset what-if</button>
      <h2>Decision diff</h2>
      {wiDiff.length ? <ul className="diff">{wiDiff.map((d, i) => <li key={i}><strong>{d.label}</strong>: {d.from} → <strong>{d.to}</strong></li>)}</ul>
        : <p className="empty">No decision changes under the current what-if switches.</p>}
    </section>}

    {tab === 'ai' && <section>
      <h2>Optional AI scenario suggestions (bring your own key)</h2>
      <p>The core needs no AI and makes <strong>zero calls</strong>. If you want suggestions, use <em>your own</em> key with any
        OpenAI-compatible endpoint. The key is held in memory only — never stored, exported, or logged — and there is no embedded key.
        Suggestions are labelled <strong>unverified</strong> and added only if you accept them.</p>
      <div className="form">
        <label>Your API key<input type="password" autoComplete="off" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="sk-… (memory only)" /></label>
        <label>Base URL<input value={baseUrl} onChange={e => setBaseUrl(e.target.value)} /></label>
        <label>Model<input value={model} onChange={e => setModel(e.target.value)} /></label>
        <label>Max output tokens (hard cap, ≤2000)<input type="number" min="1" max="2000" value={maxOut} onChange={e => setMaxOut(Number(e.target.value))} /></label>
        <label className="wide">Goal<textarea rows={3} value={goal} onChange={e => setGoal(e.target.value)} /></label>
      </div>
      <p className="estimate">Pre-run estimate: <strong>{estimate.calls} call</strong> · ~{estimate.estInputTokens} input tokens ·
        output hard-capped at <strong>{estimate.maxOutputTokens} tokens</strong> · total token cap <strong>{estimate.tokenCap}</strong>.
        Cost depends on your provider/model pricing — check it before generating.</p>
      <button className="primary" disabled={aiBusy} onClick={generate}>
        {aiBusy ? 'Generating…' : `Generate suggestions (1 call, cap ${estimate.tokenCap} tokens)`}</button>
      {suggested.length > 0 && <><h3>Unverified suggestions</h3>
        <ul className="results">{suggested.map(s => <li key={s.id} className="result appr"><span className="lamp" aria-hidden />
          <div><strong>{s.label}</strong> <code>{s.tool}:{s.action} {s.resource} [{s.environment}]</code>
          <div><button onClick={() => { setSteps(isSample ? [s] : [...steps, s]); setIsSample(false);
            setSuggested(suggested.filter(x => x.id !== s.id)); setMsg('Suggestion accepted into scenario — simulated, not executed.') }}>Accept step</button></div></div></li>)}</ul></>}
      <h2>Export simulation report</h2>
      <p>Exports contain permissions, steps and decisions only — never your API key.</p>
      <div className="row">
        <button onClick={() => download('scopewhatif-report.md', exportMarkdown(perms, results, blast), 'text/markdown')}>Download Markdown</button>
        <button onClick={() => download('scopewhatif-report.csv', exportCSV(results), 'text/csv')}>Download CSV</button>
      </div>
    </section>}
    <footer>ScopeWhatIf v0.1.0 · simulates, never executes · local-first, no login, zero-call core · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
