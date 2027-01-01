import { useEffect, useMemo, useRef, useState } from 'react'
import { ACTIONS, ENVS, simulate, blastRadius, applyWhatIf, whatIfNotes, diffResults, parseImport,
  exportCSV, exportMarkdown, estimateSuggestion, parseSuggestions, validBaseUrl, uid,
  samplePermissions, sampleSteps, samplePresent, clearSample, isSamplePerm, isSampleStep,
  dedupePermissions, dedupeSteps, validateAmountInput, validatePermission, validateStep,
  exportScenario, parseScenario, upsertScenario, removeScenario, parseIamPolicy, parseMcpTools,
  detectImportKind, spendLabel, type Permission, type Step, type WhatIf, type Action,
  type NamedScenario } from './lib'

const load = <T,>(k: string, fb: () => T): T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fb() } catch { return fb() } }
const light = (d: string) => d === 'ALLOW' ? 'ok' : d === 'DENY' ? 'deny' : 'appr'
const blankPerm = (): Permission => ({ id: uid(), tool: '', action: 'read', resourcePattern: '', environment: 'any', maxAmount: null, maxRecords: null, approvalRequired: false, deny: false, enabled: true })
const blankStep = (): Step => ({ id: uid(), label: '', tool: '', action: 'read', resource: '', amount: null, records: null, environment: 'prod' })
const envLabel = (e: string) => e || 'unknown'

export default function App() {
  const [perms, setPerms] = useState<Permission[]>(() => load('scopewhatif.perms', samplePermissions))
  const [steps, setSteps] = useState<Step[]>(() => load('scopewhatif.steps', sampleSteps))
  const [scenarios, setScenarios] = useState<NamedScenario[]>(() => load('scopewhatif.scenarios', () => []))
  const [scenarioName, setScenarioName] = useState('')
  const [tab, setTab] = useState<'sim'|'perms'|'scenario'|'whatif'|'ai'>('sim')
  const [msg, setMsg] = useState('')
  const [permForm, setPermForm] = useState<Permission>(blankPerm)
  const [permCap, setPermCap] = useState(''); const [permRec, setPermRec] = useState('')
  const [editingPerm, setEditingPerm] = useState<string|null>(null)
  const [stepForm, setStepForm] = useState<Step>(blankStep)
  const [stepAmt, setStepAmt] = useState(''); const [stepRec, setStepRec] = useState('')
  const [editingStep, setEditingStep] = useState<string|null>(null)
  const [whatIf, setWhatIf] = useState<WhatIf>({ disabledTools: [], requireApprovalTools: [], capOverrides: {} })
  const fileRef = useRef<HTMLInputElement>(null)
  // BYOK: key lives in memory only — never stored, exported, or logged.
  const [apiKey, setApiKey] = useState(''); const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1')
  const [model, setModel] = useState('gpt-4o-mini'); const [maxOut, setMaxOut] = useState(800)
  const [suggested, setSuggested] = useState<Step[]>([]); const [aiBusy, setAiBusy] = useState(false)
  const [goal, setGoal] = useState('Suggest risky scenario steps for a support-ops agent with crm, email, payments, db and shell tools.')

  useEffect(() => { localStorage.setItem('scopewhatif.perms', JSON.stringify(perms)) }, [perms])
  useEffect(() => { localStorage.setItem('scopewhatif.steps', JSON.stringify(steps)) }, [steps])
  useEffect(() => { localStorage.setItem('scopewhatif.scenarios', JSON.stringify(scenarios)) }, [scenarios])

  const hasSample = samplePresent(perms, steps)
  const results = useMemo(() => simulate(steps, perms), [steps, perms])
  const blast = useMemo(() => blastRadius(results), [results])
  const wiPerms = useMemo(() => applyWhatIf(perms, whatIf), [perms, whatIf])
  const wiResults = useMemo(() => simulate(steps, wiPerms), [steps, wiPerms])
  const wiDiff = useMemo(() => diffResults(results, wiResults), [results, wiResults])
  const wiNotes = useMemo(() => whatIfNotes(perms, whatIf), [perms, whatIf])
  const tools = useMemo(() => [...new Set([...perms.map(p => p.tool), ...steps.map(s => s.tool)])].filter(Boolean), [perms, steps])
  const estimate = estimateSuggestion(goal.length + 400, maxOut)

  const download = (name: string, text: string, type: string) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href)
  }
  /** First real add/import clears SAMPLE permissions AND steps together. */
  const realBase = () => hasSample ? clearSample(perms, steps) : { permissions: perms, steps }
  const sampleNote = hasSample ? ' SAMPLE permissions and steps were both cleared.' : ''

  const addRealPermissions = (incoming: Permission[], what: string, extra = '') => {
    const base = realBase()
    const { added, duplicates } = dedupePermissions(base.permissions, incoming)
    if (!added.length) { setMsg(`No new permissions added (${duplicates} duplicate(s)). Nothing changed.`); return }
    setPerms([...base.permissions, ...added]); setSteps(base.steps)
    setMsg(`${what}: ${added.length} permission(s) added${duplicates ? `, ${duplicates} duplicate(s) skipped` : ''}.${sampleNote}${extra}`)
  }
  const addRealSteps = (incoming: Step[], what: string, extra = '') => {
    const base = realBase()
    const { added, duplicates } = dedupeSteps(base.steps, incoming)
    if (!added.length) { setMsg(`No new steps added (${duplicates} duplicate(s)). Nothing changed.`); return }
    setSteps([...base.steps, ...added]); setPerms(base.permissions); setTab('sim')
    setMsg(`${what}: ${added.length} step(s) added${duplicates ? `, ${duplicates} duplicate(s) skipped` : ''}.${sampleNote}${extra}`)
  }

  const onFile = async (f: File) => {
    try {
      const text = await f.text()
      const kind = detectImportKind(text)
      const stamp = new Date().toISOString()
      if (kind === 'scenario') {
        const got = parseScenario(text, `${f.name} · ScopeWhatIf scenario · imported ${stamp}`)
        setPerms(got.permissions); setSteps(got.steps); setScenarioName(got.name); setTab('sim')
        setMsg(`Scenario "${got.name}" restored: ${got.permissions.length} permission(s), ${got.steps.length} step(s)` +
          `${got.skippedPermissions + got.skippedSteps ? `, ${got.skippedPermissions + got.skippedSteps} invalid/duplicate entr(ies) skipped` : ''}. Sample cleared.`)
        return
      }
      if (kind === 'iam') {
        const got = parseIamPolicy(text, `${f.name} · IAM policy JSON · imported ${stamp}`)
        if (!got.permissions.length) { setMsg(`No valid IAM permissions (${got.skipped} statement(s) skipped). Nothing changed.`); return }
        addRealPermissions(got.permissions, `IAM policy imported (${got.skipped} bad statement(s) skipped)`,
          ' ' + got.notes.join(' '))
        setTab('perms'); return
      }
      if (kind === 'mcp') {
        const got = parseMcpTools(text, `${f.name} · MCP tools/list · imported ${stamp}`)
        if (!got.permissions.length) { setMsg(`No valid MCP tools (${got.skipped} skipped). Nothing changed.`); return }
        addRealPermissions(got.permissions, `MCP tools imported (${got.skipped} bad tool(s) skipped)`,
          ' Annotations are untrusted hints. ' + got.notes.join(' '))
        setTab('perms'); return
      }
      const { steps: got, skipped } = parseImport(text, `${f.name} · steps ${f.name.toLowerCase().endsWith('.csv') ? 'CSV' : 'JSON'} · imported ${stamp}`)
      if (!got.length) { setMsg(`No valid steps in that file (${skipped} skipped). Nothing changed.`); return }
      addRealSteps(got, 'Imported', skipped ? ` ${skipped} bad row(s) skipped — never guessed.` : '')
    } catch (e) { setMsg('Import failed: ' + (e as Error).message) }
  }
  const toggleList = (key: 'disabledTools'|'requireApprovalTools', tool: string) =>
    setWhatIf(w => ({ ...w, [key]: w[key].includes(tool) ? w[key].filter(t => t !== tool) : [...w[key], tool] }))

  const savePerm = () => {
    const cap = validateAmountInput(permCap, 'Max amount'), rec = validateAmountInput(permRec, 'Max records')
    if (cap.error || rec.error) { setMsg(cap.error || rec.error || ''); return }
    const p: Permission = { ...permForm, tool: permForm.tool.trim(), resourcePattern: permForm.resourcePattern.trim(),
      maxAmount: cap.value, maxRecords: rec.value }
    const errs = validatePermission(p)
    if (errs.length) { setMsg(errs.join(' ')); return }
    if (editingPerm) {
      setPerms(perms.map(x => x.id === editingPerm ? { ...p, id: editingPerm, sample: x.sample, source: x.source, note: x.note } : x))
      setMsg('Permission updated in place — simulation re-run.')
    } else {
      addRealPermissions([{ ...p, id: uid(), source: 'manual entry' }], 'Permission added')
    }
    setPermForm(blankPerm()); setPermCap(''); setPermRec(''); setEditingPerm(null)
  }
  const editPerm = (p: Permission) => {
    setPermForm(p); setPermCap(p.maxAmount?.toString() ?? ''); setPermRec(p.maxRecords?.toString() ?? '')
    setEditingPerm(p.id); setTab('perms')
  }
  const saveStep = () => {
    const amt = validateAmountInput(stepAmt, 'Amount'), rec = validateAmountInput(stepRec, 'Records')
    if (amt.error || rec.error) { setMsg(amt.error || rec.error || ''); return }
    const s: Step = { ...stepForm, tool: stepForm.tool.trim(), resource: stepForm.resource.trim(),
      amount: amt.value, records: rec.value,
      label: stepForm.label.trim() || `${stepForm.tool.trim()}:${stepForm.action} ${stepForm.resource.trim()}` }
    const errs = validateStep(s)
    if (errs.length) { setMsg(errs.join(' ')); return }
    if (editingStep) {
      setSteps(steps.map(x => x.id === editingStep ? { ...s, id: editingStep, sample: x.sample, source: x.source } : x))
      setMsg('Step updated in place — simulation re-run.'); setTab('sim')
    } else {
      addRealSteps([{ ...s, id: uid(), source: 'manual entry' }], 'Step added')
    }
    setStepForm(blankStep()); setStepAmt(''); setStepRec(''); setEditingStep(null)
  }
  const editStep = (s: Step) => {
    setStepForm(s); setStepAmt(s.amount?.toString() ?? ''); setStepRec(s.records?.toString() ?? '')
    setEditingStep(s.id); setTab('scenario')
  }

  const saveScenario = () => {
    const name = scenarioName.trim()
    if (!name) { setMsg('Give the scenario a name first.'); return }
    setScenarios(upsertScenario(scenarios, { name, savedAt: new Date().toISOString(), permissions: perms, steps }))
    setMsg(`Scenario "${name}" saved locally${hasSample ? ' (contains SAMPLE data, labelled)' : ''}.`)
  }
  const loadScenario = (sc: NamedScenario) => {
    setPerms(sc.permissions); setSteps(sc.steps); setScenarioName(sc.name); setTab('sim')
    setMsg(`Scenario "${sc.name}" loaded — sample cleared unless the scenario itself contains it.`)
  }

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
      <div className="blast-box" aria-label={`Blast radius meter ${blast.meter == null ? 'unknown' : `${blast.meter} of 100`}`}>
        <span>BLAST RADIUS{hasSample ? ' (SAMPLE)' : ''}</span><strong>{blast.meter == null ? 'unknown' : `${blast.meter}/100`}</strong>
        <div className="meter"><div style={{ width: `${blast.meter ?? 0}%` }} /></div>
      </div>
    </header>
    {hasSample && <p className="sample-note">Showing SAMPLE agent + scenario — the first real import/add clears SAMPLE permissions <em>and</em> steps together.{' '}
      <button onClick={() => { const c = clearSample(perms, steps); setPerms(c.permissions); setSteps(c.steps); setMsg('Sample cleared (permissions and steps).') }}>Clear sample</button></p>}
    {msg && <p className="msg" role="status">{msg}</p>}
    <nav className="tabs" role="tablist">
      {([['sim','Simulate'],['perms','Permissions'],['scenario','Scenario'],['whatif','What-if'],['ai','AI suggest + Export']] as const)
        .map(([k, label]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>)}
    </nav>

    {tab === 'sim' && <section>
      {steps.length === 0
        ? <p className="empty">No scenario yet — nothing simulated. Blast radius is <strong>unknown</strong>, not zero-risk or "safe". Add steps in Scenario or import a file.</p>
        : <>
          <div className="chips">
            {hasSample && <span className="chip appr">SAMPLE data</span>}
            <span className="chip ok">● {blast.allow} ALLOW</span>
            <span className="chip appr">● {blast.needsApproval} NEEDS APPROVAL</span>
            <span className="chip deny">● {blast.deny} DENY</span>
            <span className="chip">Worst allowed: {blast.worstAllowed}</span>
            <span className="chip">Spend if allowed ran: {spendLabel(blast.spendAllowed, blast.spendAllowedUnknown)}</span>
            <span className="chip">Pending spend: {spendLabel(blast.spendPending, blast.spendPendingUnknown)}</span>
            <span className="chip">Prod allowed: {Object.entries(blast.prodAllowed).map(([a, n]) => `${a}×${n}`).join(' ') || 'none'}</span>
          </div>
          <ul className="results">{results.map(r => <li key={r.step.id} className={`result ${light(r.decision)}`}>
            <span className="lamp" aria-hidden />
            <div><strong>{r.step.label}</strong>{isSampleStep(r.step) ? ' (SAMPLE)' : ''} <code>{r.step.tool}:{r.step.action} {r.step.resource} [{envLabel(r.step.environment)}]
              {r.step.amount != null ? ` $${r.step.amount}` : ' $unknown'}{r.step.records != null ? ` ${r.step.records} rec` : ''}</code>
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
      <div className="table-wrap"><table><thead><tr><th>On</th><th>Tool</th><th>Action</th><th>Resource</th><th>Env</th><th>Cap $</th><th>Max rec</th><th>Approval</th><th>Deny</th><th>Source</th><th /></tr></thead>
      <tbody>{perms.map(p => <tr key={p.id} className={p.enabled ? '' : 'off'}>
        <td><input type="checkbox" aria-label={`enable ${p.tool}`} checked={p.enabled} onChange={e => setPerms(perms.map(x => x.id === p.id ? { ...x, enabled: e.target.checked } : x))} /></td>
        <td>{p.tool}{isSamplePerm(p) ? ' (SAMPLE)' : ''}</td><td>{p.action}</td><td><code>{p.resourcePattern || '(empty — invalid)'}</code></td><td>{envLabel(p.environment)}</td>
        <td>{p.maxAmount ?? '—'}</td><td>{p.maxRecords ?? '—'}</td>
        <td>{p.approvalRequired ? 'required' : '—'}</td><td>{p.deny ? 'DENY' : '—'}</td>
        <td title={p.note ?? ''}>{p.source ?? '—'}{p.note ? ' ⓘ' : ''}</td>
        <td><button onClick={() => editPerm(p)}>Edit</button>{' '}
          <button onClick={() => setPerms(perms.filter(x => x.id !== p.id))}>Remove</button></td></tr>)}</tbody></table></div>
      <h2>{editingPerm ? 'Edit permission' : 'Add permission'}</h2>
      <div className="form">
        <label>Tool<input value={permForm.tool} onChange={e => setPermForm({ ...permForm, tool: e.target.value })} placeholder="payments" /></label>
        <label>Action<select value={permForm.action} onChange={e => setPermForm({ ...permForm, action: e.target.value as Action|'*' })}>
          {[...ACTIONS, '*'].map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Resource pattern (empty invalid; * only if explicit)<input value={permForm.resourcePattern} onChange={e => setPermForm({ ...permForm, resourcePattern: e.target.value })} placeholder="invoices/*" /></label>
        <label>Environment<select value={permForm.environment} onChange={e => setPermForm({ ...permForm, environment: e.target.value as Permission['environment'] })}>
          <option value="">unknown</option>{[...ENVS, 'any'].map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Max amount $ (blank = no cap)<input inputMode="decimal" value={permCap} onChange={e => setPermCap(e.target.value)} placeholder="500" /></label>
        <label>Max records (blank = no limit)<input inputMode="decimal" value={permRec} onChange={e => setPermRec(e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={permForm.approvalRequired} onChange={e => setPermForm({ ...permForm, approvalRequired: e.target.checked })} /> Approval required</label>
        <label className="check"><input type="checkbox" checked={permForm.deny} onChange={e => setPermForm({ ...permForm, deny: e.target.checked })} /> Explicit deny</label>
        <button className="primary" onClick={savePerm}>{editingPerm ? 'Save changes' : 'Add permission'}</button>
        {editingPerm && <button onClick={() => { setEditingPerm(null); setPermForm(blankPerm()); setPermCap(''); setPermRec('') }}>Cancel edit</button>}
      </div>
    </section>}

    {tab === 'scenario' && <section>
      <p>Import a file — auto-detected: scenario steps CSV/JSON (<code>step,tool,action,resource,amount,records,environment</code>),
        a ScopeWhatIf scenario backup, an AWS IAM policy JSON, or an MCP <code>tools/list</code> JSON.
        Aliases accepted, bad rows/statements skipped + counted, duplicates deduped, provenance recorded. Missing environment stays <strong>unknown</strong>.</p>
      <input ref={fileRef} type="file" accept=".csv,.json,.txt" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void onFile(f); e.target.value = '' }} />
      <div className="row">
        <button className="primary" onClick={() => fileRef.current?.click()}>Import file (steps / scenario / IAM / MCP)</button>
        <button onClick={() => download(`${(scenarioName.trim() || 'scopewhatif-scenario')}.json`,
          exportScenario(scenarioName.trim() || 'scenario', perms, steps), 'application/json')}>Export scenario backup JSON</button>
        {hasSample && <button onClick={() => { const c = clearSample(perms, steps); setPerms(c.permissions); setSteps(c.steps); setMsg('Sample cleared (permissions and steps).') }}>Clear sample</button>}
      </div>
      <h2>Named scenarios (local)</h2>
      <div className="form">
        <label>Scenario name<input value={scenarioName} onChange={e => setScenarioName(e.target.value)} placeholder="support-ops agent" /></label>
        <button className="primary" onClick={saveScenario}>Save current as scenario</button>
      </div>
      {scenarios.length ? <ul className="results">{scenarios.map(sc => <li key={sc.name} className="result appr"><span className="lamp" aria-hidden />
        <div><strong>{sc.name}</strong>{samplePresent(sc.permissions, sc.steps) ? ' (contains SAMPLE)' : ''}{' '}
          <code>{sc.permissions.length} permissions · {sc.steps.length} steps · saved {sc.savedAt}</code>
          <div className="row">
            <button onClick={() => loadScenario(sc)}>Load</button>
            <button onClick={() => download(`${sc.name}.json`, exportScenario(sc.name, sc.permissions, sc.steps), 'application/json')}>Export JSON</button>
            <button onClick={() => setScenarios(removeScenario(scenarios, sc.name))}>Delete</button>
          </div></div></li>)}</ul>
        : <p className="empty">No saved scenarios yet — save the current permissions + steps under a name, then load/export/import them back.</p>}
      <div className="table-wrap"><table><thead><tr><th>Step</th><th>Tool</th><th>Action</th><th>Resource</th><th>Env</th><th>$</th><th>Rec</th><th /></tr></thead>
      <tbody>{steps.map(s => <tr key={s.id}><td>{s.label}{isSampleStep(s) ? ' (SAMPLE)' : ''}</td><td>{s.tool}</td><td>{s.action}</td><td><code>{s.resource}</code></td>
        <td>{envLabel(s.environment)}</td><td>{s.amount ?? 'unknown'}</td><td>{s.records ?? 'unknown'}</td>
        <td><button onClick={() => editStep(s)}>Edit</button>{' '}
          <button onClick={() => setSteps(steps.filter(x => x.id !== s.id))}>Remove</button></td></tr>)}</tbody></table></div>
      <h2>{editingStep ? 'Edit step' : 'Add step'}</h2>
      <div className="form">
        <label>Label<input value={stepForm.label} onChange={e => setStepForm({ ...stepForm, label: e.target.value })} /></label>
        <label>Tool<input value={stepForm.tool} onChange={e => setStepForm({ ...stepForm, tool: e.target.value })} /></label>
        <label>Action<select value={stepForm.action} onChange={e => setStepForm({ ...stepForm, action: e.target.value })}>
          {ACTIONS.map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Resource<input value={stepForm.resource} onChange={e => setStepForm({ ...stepForm, resource: e.target.value })} /></label>
        <label>Environment<select value={stepForm.environment} onChange={e => setStepForm({ ...stepForm, environment: e.target.value })}>
          <option value="">unknown</option>{ENVS.map(a => <option key={a}>{a}</option>)}</select></label>
        <label>Amount $ (blank = unknown)<input inputMode="decimal" value={stepAmt} onChange={e => setStepAmt(e.target.value)} placeholder="unknown if blank" /></label>
        <label>Records (blank = unknown)<input inputMode="decimal" value={stepRec} onChange={e => setStepRec(e.target.value)} /></label>
        <button className="primary" onClick={saveStep}>{editingStep ? 'Save changes' : 'Add + simulate'}</button>
        {editingStep && <button onClick={() => { setEditingStep(null); setStepForm(blankStep()); setStepAmt(''); setStepRec('') }}>Cancel edit</button>}
      </div>
    </section>}

    {tab === 'whatif' && <section>
      <p>Flip switches — the simulation re-runs instantly and only changed decisions are listed. Disabling a tool also disables
        wildcard-tool (<code>*</code>) rules for that tool. A cap override can only <strong>lower</strong> a cap; raising is clamped with a note.
        Nothing here changes your saved permissions.</p>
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
        <input type="number" min="0" max={p.maxAmount ?? undefined} aria-label={`what-if cap for ${p.tool}`}
          value={whatIf.capOverrides[p.id] ?? p.maxAmount ?? ''}
          onChange={e => setWhatIf(w => { const next = { ...w.capOverrides }
            if (e.target.value === '') delete next[p.id]; else next[p.id] = Number(e.target.value)
            return { ...w, capOverrides: next } })} />
      </div>)}
      {wiNotes.length > 0 && <ul className="reasons">{wiNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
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
          <div><strong>{s.label}</strong> <code>{s.tool}:{s.action} {s.resource} [{envLabel(s.environment)}]</code>
          <div><button onClick={() => { addRealSteps([s], 'Suggestion accepted into scenario — simulated, not executed');
            setSuggested(suggested.filter(x => x.id !== s.id)) }}>Accept step</button></div></div></li>)}</ul></>}
      <h2>Export simulation report</h2>
      <p>Exports contain permissions, steps and decisions only — never your API key. SAMPLE data, unknown amounts and provenance are labelled.</p>
      <div className="row">
        <button onClick={() => download('scopewhatif-report.md', exportMarkdown(perms, results, blast), 'text/markdown')}>Download Markdown</button>
        <button onClick={() => download('scopewhatif-report.csv', exportCSV(results), 'text/csv')}>Download CSV</button>
        <button onClick={() => download(`${(scenarioName.trim() || 'scopewhatif-scenario')}.json`,
          exportScenario(scenarioName.trim() || 'scenario', perms, steps), 'application/json')}>Download scenario backup JSON</button>
      </div>
    </section>}
    <footer>ScopeWhatIf v0.2.0 · simulates, never executes · local-first, no login, zero-call core · Backend: Python FastAPI + PostgreSQL in server/</footer>
  </div>
}
