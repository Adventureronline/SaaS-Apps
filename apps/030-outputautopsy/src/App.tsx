import { useEffect, useMemo, useState } from 'react';
import { summarize, parseImport, mergeIncidents, postmortem, summaryMarkdown, exportJSON,
         exportProbeDeckJSON, estimateDraft, draftPrompt, sample, hasSample, isSampleIncident,
         transitionStatus, updateIncident, removeIncident, ALLOWED_TRANSITIONS,
         isValidDay, parseUsersAffected, fetchAIIncidentDatabase, APP_VERSION,
         CATEGORIES, SEVERITIES, STATUSES,
         type Incident, type Category, type Severity, type Status, type YesNoUnknown } from './lib';

const load = <T,>(k:string, fb:()=>T):T => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) as T : fb(); } catch { return fb(); } };
const download = (name:string, text:string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text],{type:'text/plain'})); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
};
const today = () => new Date().toISOString().slice(0,10);
const emptyForm = { date:today(), model:'', promptSummary:'', badOutput:'',
  expectedOutput:'', category:'hallucination' as Category, severity:'sev3' as Severity, usersAffected:'',
  detectedBy:'user', status:'open' as Status, rootCause:'', fix:'', regressionTest:'unknown' as YesNoUnknown,
  resolvedDate:'', link:'', actionItemsText:'' };
type Form = typeof emptyForm;
const formOf = (i:Incident):Form => ({ date:i.date, model:i.model, promptSummary:i.promptSummary,
  badOutput:i.badOutput, expectedOutput:i.expectedOutput, category:i.category, severity:i.severity,
  usersAffected:i.usersAffected===null?'':String(i.usersAffected), detectedBy:i.detectedBy||'user',
  status:i.status, rootCause:i.rootCause, fix:i.fix, regressionTest:i.regressionTest,
  resolvedDate:i.resolvedDate, link:i.link,
  actionItemsText:i.actionItems.map(a=>[a.text,a.due,a.done?'done':''].filter(Boolean).join(' | ')).join('\n') });
const parseActionLines = (text:string) => text.split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{
  const [t,due,done] = l.split('|').map(x=>x.trim());
  return { text:t??'', due:isValidDay(due??'')?due:'', done:/^(done|yes|true|x)$/i.test(done??'') };
}).filter(a=>a.text);
const transitionLabel = (from:Status, to:Status) =>
  (to==='open' && (from==='fixed'||from==='closed')) ? '↩ Reopen'
  : to==='investigating' ? '🔎 Investigating' : to==='fixed' ? '✅ Mark fixed'
  : to==='closed' ? '🗄 Close' : '↩ Open';

export default function App() {
  const [now] = useState(() => new Date());
  const [incidents, setIncidents] = useState<Incident[]>(() => load('outputautopsy.incidents', () => sample(new Date())));
  const [tab, setTab] = useState<'cases'|'trends'|'add'|'export'>('cases');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>('');
  const [importText, setImportText] = useState('');
  const [importMsg, setImportMsg] = useState('');
  const [form, setForm] = useState<Form>(emptyForm);
  const [editingId, setEditingId] = useState<string>('');
  const [formMsg, setFormMsg] = useState('');
  const [seedMsg, setSeedMsg] = useState('');
  const [seedBusy, setSeedBusy] = useState(false);
  // BYO-key draft settings — key is local-only, masked, never exported/logged.
  const [baseUrl, setBaseUrl] = useState(() => load('outputautopsy.baseUrl', () => 'https://api.openai.com/v1'));
  const [draftModel, setDraftModel] = useState(() => load('outputautopsy.draftModel', () => ''));
  const [apiKey, setApiKey] = useState(() => { try { return localStorage.getItem('outputautopsy.key') ?? ''; } catch { return ''; } });
  const [priceIn, setPriceIn] = useState(1); const [priceOut, setPriceOut] = useState(2);
  const [maxOutTokens, setMaxOutTokens] = useState(800); const [maxCost, setMaxCost] = useState(0.05);
  const [draft, setDraft] = useState(''); const [draftErr, setDraftErr] = useState(''); const [draftBusy, setDraftBusy] = useState(false);

  useEffect(()=>{ localStorage.setItem('outputautopsy.incidents', JSON.stringify(incidents)); },[incidents]);
  useEffect(()=>{ localStorage.setItem('outputautopsy.baseUrl', JSON.stringify(baseUrl)); },[baseUrl]);
  useEffect(()=>{ localStorage.setItem('outputautopsy.draftModel', JSON.stringify(draftModel)); },[draftModel]);
  useEffect(()=>{ try { apiKey ? localStorage.setItem('outputautopsy.key', apiKey) : localStorage.removeItem('outputautopsy.key'); } catch {} },[apiKey]);

  const samplePresent = hasSample(incidents);
  const s = useMemo(()=>summarize(incidents, now),[incidents,now]);
  const selected = incidents.find(i=>i.id===selectedId) ?? incidents[0];
  const visible = incidents
    .filter(i => filter==='all' || i.category===filter || i.severity===filter || i.status===filter
      || (filter==='repeat' && s.analyses[i.id]?.repeat)
      || (filter==='critical' && s.analyses[i.id]?.openCritical))
    .filter(i => !search || JSON.stringify(i).toLowerCase().includes(search.toLowerCase()))
    .sort((a,b)=>b.date.localeCompare(a.date));
  const estimate = selected ? estimateDraft(selected, priceIn, priceOut, maxOutTokens, maxCost) : null;
  const maxTrend = Math.max(1, ...s.trend.map(t=>t.weighted));

  /** First real add/import/fetch auto-clears SAMPLE; re-imports upsert by id. */
  const mergeReal = (rows:Incident[]) => {
    const base = samplePresent && !rows.every(isSampleIncident)
      ? incidents.filter(i=>!isSampleIncident(i)) : incidents;
    const report = mergeIncidents(base, rows);
    setIncidents(report.incidents);
    return report;
  };
  const doImport = () => {
    const { incidents: rows, skipped } = parseImport(importText);
    if (!rows.length) { setImportMsg(`No usable rows. ${skipped} bad row(s) skipped — each row needs a real calendar date (impossible dates like 2027-02-31 are rejected).`); return; }
    const r = mergeReal(rows);
    setImportMsg(`Import report: ${r.added} added, ${r.updated} updated, ${r.skipped+skipped} skipped (${skipped} bad row(s), ${r.skipped} unchanged duplicate(s)).`);
    setTab('cases');
  };
  const formFields = () => ({
    date:form.date, model:form.model.trim(), promptSummary:form.promptSummary, badOutput:form.badOutput,
    expectedOutput:form.expectedOutput, category:form.category, severity:form.severity,
    usersAffected: parseUsersAffected(form.usersAffected),
    detectedBy:form.detectedBy, status:form.status, rootCause:form.rootCause, fix:form.fix,
    regressionTest:form.regressionTest, resolvedDate:form.resolvedDate, link:form.link,
    actionItems: parseActionLines(form.actionItemsText),
  });
  const validateForm = ():boolean => {
    if (!isValidDay(form.date)) { setFormMsg('Date must be a real calendar date — impossible dates (e.g. 2027-02-31) are rejected, never rolled over.'); return false; }
    if (form.resolvedDate && !isValidDay(form.resolvedDate)) { setFormMsg('Resolved date must be a real calendar date or blank (unknown).'); return false; }
    if (!form.model.trim()) { setFormMsg('Model is required (use “unknown” if you genuinely do not know).'); return false; }
    setFormMsg(form.usersAffected.trim()!=='' && parseUsersAffected(form.usersAffected)===null
      ? 'Note: users affected was negative/non-numeric, so it is recorded as unknown — never 0.' : '');
    return true;
  };
  const addIncident = () => {
    if (!validateForm()) return;
    let inc: Incident = { id:`inc-${Date.now()}`, ...formFields(), status:'open', resolvedDate:'' };
    inc = form.status==='open' ? inc
      : transitionStatus(inc, form.status, today());
    if ((form.status==='fixed'||form.status==='closed') && form.resolvedDate)
      inc = { ...inc, resolvedDate:form.resolvedDate };
    mergeReal([inc]);
    setForm(emptyForm); setTab('cases');
  };
  const startEdit = (i:Incident) => { setEditingId(i.id); setForm(formOf(i)); setFormMsg(''); setTab('add'); };
  const saveEdit = () => {
    const orig = incidents.find(i=>i.id===editingId);
    if (!orig || !validateForm()) return;
    let patched: Incident = { ...orig, ...formFields() };
    if (patched.status!==orig.status) {
      if (!ALLOWED_TRANSITIONS[orig.status].includes(patched.status)) {
        setFormMsg(`Status cannot move ${orig.status} → ${patched.status} directly. Reopen first, then move forward.`);
        return;
      }
      // Resolved date untouched in the form: lifecycle stamps/clears it.
      if (form.resolvedDate===orig.resolvedDate)
        patched = transitionStatus({ ...patched, status:orig.status, resolvedDate:orig.resolvedDate }, patched.status, today());
      else if (patched.status==='open' || patched.status==='investigating')
        patched = { ...patched, resolvedDate:'' };
    }
    setIncidents(updateIncident(incidents, orig.id, patched));
    setEditingId(''); setForm(emptyForm); setTab('cases');
  };
  const deleteIncident = (i:Incident) => {
    if (!window.confirm(`Delete case ${i.id} (${i.date} · ${i.category})? This cannot be undone.`)) return;
    setIncidents(removeIncident(incidents, i.id));
    if (selectedId===i.id) setSelectedId('');
    if (editingId===i.id) { setEditingId(''); setForm(emptyForm); }
  };
  const moveStatus = (i:Incident, next:Status) =>
    setIncidents(updateIncident(incidents, i.id, transitionStatus(i, next, today())));
  const fetchSeed = async () => {
    setSeedBusy(true); setSeedMsg('');
    const r = await fetchAIIncidentDatabase();
    setSeedBusy(false);
    if (r.error || !r.incidents.length) { setSeedMsg(r.error ?? 'unknown — fetch failed. Your existing data is unchanged.'); return; }
    const report = mergeReal(r.incidents);
    setSeedMsg(`Fetched ${r.incidents.length} incident(s) from ${r.source} at ${r.fetchedAt}: ${report.added} added, ${report.updated} updated, ${report.skipped} skipped (duplicates). Category/severity/status are unknown — classify them yourself.`);
    setTab('cases');
  };
  const generateDraft = async () => {
    if (!selected || !estimate || estimate.overCap || !apiKey || !draftModel.trim()) return;
    setDraftBusy(true); setDraftErr(''); setDraft('');
    try {
      const res = await fetch(`${baseUrl.replace(/\/$/,'')}/chat/completions`, {
        method:'POST',
        headers:{ 'Content-Type':'application/json', Authorization:`Bearer ${apiKey}` },
        body: JSON.stringify({ model:draftModel.trim(), max_tokens:estimate.estOutputTokens,
          messages:[{role:'user', content:draftPrompt(selected)}] }),
      });
      if (!res.ok) throw new Error(`Provider returned ${res.status}. Check base URL, model and your key.`);
      const data = await res.json();
      setDraft(String(data?.choices?.[0]?.message?.content ?? '(empty response)'));
    } catch (e) { setDraftErr(e instanceof Error ? e.message : 'Draft request failed.'); }
    setDraftBusy(false);
  };

  return (
    <div className="app">
      <header>
        <div className="tape">CASE FILE · AI OUTPUT INCIDENTS</div>
        <h1>🔬 OutputAutopsy</h1>
        <p>When the AI output goes wrong in production, autopsy it properly — repeats, aging, MTTR, postmortems.
           Core is <strong>zero-call and offline</strong>; the optional AI draft uses <strong>your own key only</strong>.</p>
        {samplePresent && <p className="sample">SAMPLE incidents shown ({s.sampleCount}) — metrics below include sample data.
          Add, import or fetch a real incident and the sample is replaced automatically.</p>}
      </header>

      <section className="stats">
        <div><b>{s.total}</b><span>incidents{samplePresent?' (SAMPLE)':''}</span></div>
        <div className={s.openCritical.length?'hot':''}><b>{s.openCritical.length}</b><span>open critical</span></div>
        <div className={s.repeats.length?'hot':''}><b>{s.repeats.length}</b><span>repeat groups</span></div>
        <div><b>{s.mttrDays===null?'unknown':s.mttrDays.toFixed(1)+'d'}</b><span>MTTR ({s.mttrCount} resolved)</span></div>
        <div className={s.overdueActionCount?'hot':''}><b>{s.overdueActionCount}</b><span>overdue actions</span></div>
        <div><b>{s.warningCount}</b><span>warnings</span></div>
      </section>

      <nav className="tabs">
        {(['cases','trends','add','export'] as const).map(t =>
          <button key={t} className={tab===t?'on':''} onClick={()=>setTab(t)}>
            {t==='cases'?'🗂 Case files':t==='trends'?'📈 Timeline & trend':t==='add'?(editingId?'✏️ Edit / Import':'➕ Add / Import'):'📄 Postmortem & AI draft'}
          </button>)}
      </nav>

      {tab==='cases' && <>
        <div className="filters">
          <select value={filter} onChange={e=>setFilter(e.target.value)} aria-label="Filter">
            <option value="all">All cases</option><option value="critical">Open critical</option><option value="repeat">Repeats only</option>
            {CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
            {SEVERITIES.map(c=><option key={c} value={c}>{c}</option>)}
            {STATUSES.map(c=><option key={c} value={c}>{c}</option>)}
          </select>
          <input placeholder="Search cases…" value={search} onChange={e=>setSearch(e.target.value)} />
        </div>
        {incidents.length===0 && <p className="empty">No case files yet — nothing recorded is not a finding. Add or import your first incident.</p>}
        {visible.map(i => { const a = s.analyses[i.id]; return (
          <article key={i.id} className={`case sev-${i.severity}`} onClick={()=>setSelectedId(i.id)}>
            <div className="case-head">
              <span className="tag">{i.id}</span><span className="tag cat">{i.category}</span>
              <span className="tag">{i.severity}</span><span className="tag">{i.status}</span>
              {isSampleIncident(i) && <span className="tag repeat">SAMPLE</span>}
              {a?.repeat && <span className="tag repeat">↻ REPEAT</span>}
              {a?.openCritical && <span className="tag crit">OPEN CRITICAL{a.ageDays!==null?` · ${a.ageDays}d`:''}</span>}
              <span className="date">{i.date}</span>
            </div>
            <h3>{i.model} — {i.promptSummary || '(no prompt summary)'}</h3>
            <p className="evidence"><b>Bad:</b> {i.badOutput||'—'}<br/><b>Expected:</b> {i.expectedOutput||'—'}</p>
            <p className="meta">Users affected: {i.usersAffected ?? 'unknown'} · Detected by {i.detectedBy||'unknown'}
              {a && a.ageDays!==null ? ` · Age ${a.ageDays}d` : ''}
              {i.resolvedDate ? ` · Resolved ${i.resolvedDate}` : ''}
              {i.source ? ` · Source: ${i.source}${i.checkedAt?` (checked ${i.checkedAt})`:''}` : ''}</p>
            {(i.rootCause||i.fix) && <p className="meta">
              {i.rootCause && <><b>Root cause:</b> {i.rootCause}<br/></>}
              {i.fix && <><b>Fix:</b> {i.fix} · Regression test: {i.regressionTest}</>}</p>}
            {i.actionItems.length>0 && <ul className="warnings" style={{color:'inherit'}}>
              {i.actionItems.map((x,j)=><li key={j}>{x.done?'☑':'☐'} {x.text}{x.due?` (due ${x.due})`:''}</li>)}</ul>}
            {a && a.warnings.length>0 && <ul className="warnings">{a.warnings.map((w,j)=><li key={j}>⚠ {w}</li>)}</ul>}
            <div className="row" onClick={e=>e.stopPropagation()}>
              {ALLOWED_TRANSITIONS[i.status].map(next =>
                <button key={next} onClick={()=>moveStatus(i,next)}>{transitionLabel(i.status,next)}</button>)}
              <button onClick={()=>startEdit(i)}>✏️ Edit</button>
              <button onClick={()=>download(`probedeck-${i.id}.json`, exportProbeDeckJSON([i], apiKey))}>⬇ ProbeDeck card</button>
              <button onClick={()=>deleteIncident(i)}>🗑 Delete</button>
            </div>
          </article>);})}
      </>}

      {tab==='trends' && <section className="panel">
        <h2>Severity-weighted trend by week{samplePresent?' (includes SAMPLE)':''}</h2>
        <p className="meta">sev1=8 · sev2=4 · sev3=2 · sev4=1 · unknown=0. Future-dated incidents are flagged, not trended.</p>
        {s.trend.length===0 && <p className="empty">No dated incidents yet — no trend to show.</p>}
        {s.trend.map(t => (
          <div key={t.weekStart} className="bar-row">
            <span>Week of {t.weekStart}</span>
            <div className="bar"><div style={{width:`${Math.round(t.weighted/maxTrend*100)}%`}}/></div>
            <b>{t.weighted}</b><span className="meta">({t.incidents} incident{t.incidents===1?'':'s'})</span>
          </div>))}
        <h2>Counts</h2>
        {([['Category',s.byCategory],['Model',s.byModel],['Severity',s.bySeverity],['Status',s.byStatus]] as const).map(([title,r])=>(
          <p key={title}><b>{title}:</b> {Object.entries(r).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k} ${v}`).join(' · ')||'—'}</p>))}
        <h2>Repeat groups</h2>
        {s.repeats.length===0 ? <p className="empty">No repeats — same category on the same model has not recurred.</p>
          : s.repeats.map(r=><p key={r.key}>↻ <b>{r.category}</b> on <b>{r.model}</b> ×{r.count} ({r.ids.join(', ')})</p>)}
        <h2>Open critical aging</h2>
        {s.openCritical.length===0 ? <p className="empty">No open sev1/sev2 cases.</p>
          : s.openCritical.map(o=><p key={o.id}>🚨 {o.id} · {o.model} · {o.severity} · {o.ageDays===null?'age unknown':o.ageDays+' day(s) open'}</p>)}
      </section>}

      {tab==='add' && <section className="panel">
        <h2>{editingId ? `Edit incident ${editingId}` : 'Add incident'}</h2>
        <div className="grid">
          <label>Date<input type="date" value={form.date} onChange={e=>setForm({...form,date:e.target.value})}/></label>
          <label>Model<input value={form.model} onChange={e=>setForm({...form,model:e.target.value})} placeholder="e.g. gpt-…"/></label>
          <label>Category<select value={form.category} onChange={e=>setForm({...form,category:e.target.value as Category})}>{CATEGORIES.map(c=><option key={c}>{c}</option>)}</select></label>
          <label>Severity<select value={form.severity} onChange={e=>setForm({...form,severity:e.target.value as Severity})}>{SEVERITIES.map(c=><option key={c}>{c}</option>)}</select></label>
          <label>Status<select value={form.status} onChange={e=>setForm({...form,status:e.target.value as Status})}>{STATUSES.map(c=><option key={c}>{c}</option>)}</select></label>
          <label>Users affected (blank = unknown)<input type="number" min="0" value={form.usersAffected} onChange={e=>setForm({...form,usersAffected:e.target.value})}/></label>
          <label>Detected by<select value={form.detectedBy} onChange={e=>setForm({...form,detectedBy:e.target.value})}>
            <option>user</option><option>monitoring</option><option>review</option></select></label>
          <label>Regression test<select value={form.regressionTest} onChange={e=>setForm({...form,regressionTest:e.target.value as YesNoUnknown})}>
            <option>yes</option><option>no</option><option>unknown</option></select></label>
          <label>Resolved date<input type="date" value={form.resolvedDate} onChange={e=>setForm({...form,resolvedDate:e.target.value})}/></label>
          <label>Link (https)<input value={form.link} onChange={e=>setForm({...form,link:e.target.value})}/></label>
        </div>
        <label className="wide">Prompt summary<textarea value={form.promptSummary} onChange={e=>setForm({...form,promptSummary:e.target.value})}/></label>
        <label className="wide">Bad output<textarea value={form.badOutput} onChange={e=>setForm({...form,badOutput:e.target.value})}/></label>
        <label className="wide">Expected output<textarea value={form.expectedOutput} onChange={e=>setForm({...form,expectedOutput:e.target.value})}/></label>
        <label className="wide">Root cause (human)<textarea value={form.rootCause} onChange={e=>setForm({...form,rootCause:e.target.value})}/></label>
        <label className="wide">Fix<textarea value={form.fix} onChange={e=>setForm({...form,fix:e.target.value})}/></label>
        <label className="wide">Action items — one per line: text | YYYY-MM-DD | done
          <textarea value={form.actionItemsText} onChange={e=>setForm({...form,actionItemsText:e.target.value})}
            placeholder={'Add regression test | 2027-02-01\nAudit grounding | 2027-01-20 | done'}/></label>
        {formMsg && <p className="warnings">⚠ {formMsg}</p>}
        {editingId
          ? <div className="row">
              <button className="primary" onClick={saveEdit}>Save changes</button>
              <button onClick={()=>{setEditingId('');setForm(emptyForm);setFormMsg('');}}>Cancel edit</button>
            </div>
          : <button className="primary" onClick={addIncident} disabled={!form.date||!form.model.trim()}>File case</button>}
        <h2>Import CSV / JSON</h2>
        <p className="meta">Columns/keys: date, model, prompt_summary, bad_output, expected_output, category, severity,
          users_affected, detected_by, status, root_cause, fix, regression_test, resolved_date, action_items (“text|YYYY-MM-DD; …”), link.
          Langfuse / LangSmith / Sentry / PagerDuty / Jira exports also map (title/summary/name, created/start_time/first_seen,
          level/urgency/priority, triggered/acknowledged/unresolved/to-do statuses).
          This app’s own JSON backup (including legacy v0.1 backups) restores 100%.
          Re-importing the same ids updates in place — no duplicates. Bad rows are skipped and counted;
          unknown category/severity stays unknown.</p>
        <textarea className="import" value={importText} onChange={e=>setImportText(e.target.value)}
          placeholder={'date,model,category,severity,status\n2027-01-10,my-model,hallucination,sev2,open'} />
        <button className="primary" onClick={doImport}>Import</button>
        {importMsg && <p className="meta">{importMsg}</p>}
        <h2>Seed from AI Incident Database</h2>
        <p className="meta">On-demand only — nothing is fetched until you press this. Public incidents from
          incidentdatabase.ai are imported labelled with source + fetch time (not sample);
          category/severity/status stay unknown for you to classify. If the fetch fails
          (its API may require an account), your data is left unchanged.</p>
        <button className="primary" onClick={fetchSeed} disabled={seedBusy}>
          {seedBusy?'Fetching…':'⬇ Fetch AI Incident Database seed'}</button>
        {seedMsg && <p className="meta">{seedMsg}</p>}
      </section>}

      {tab==='export' && <section className="panel">
        <h2>Postmortem & exports{samplePresent?' (includes SAMPLE — labelled in files)':''}</h2>
        <label>Case <select value={selected?.id??''} onChange={e=>setSelectedId(e.target.value)}>
          {incidents.map(i=><option key={i.id} value={i.id}>{i.id} · {i.date} · {i.category}</option>)}
        </select></label>
        <div className="row">
          <button disabled={!selected} onClick={()=>selected&&download(`postmortem-${selected.id}.md`, postmortem(selected, now, apiKey, {allIncidents:incidents}))}>⬇ Postmortem (.md)</button>
          <button onClick={()=>download('incident-summary.md', summaryMarkdown(incidents, now, apiKey))}>⬇ Summary (.md)</button>
          <button onClick={()=>download('incidents.json', exportJSON(incidents, apiKey, now))}>⬇ JSON backup</button>
          <button disabled={!selected} onClick={()=>selected&&download(`probedeck-${selected.id}.json`, exportProbeDeckJSON([selected], apiKey))}>⬇ ProbeDeck card (this case)</button>
          <button disabled={!incidents.length} onClick={()=>download('probedeck-test-cards.json', exportProbeDeckJSON(incidents, apiKey))}>⬇ ProbeDeck cards (all)</button>
        </div>
        <p className="meta">Exports are escaped, http/https links only, repeat incidents and source provenance are
          called out in postmortems, and any key-like string is stripped even if it was pasted into a field.
          ProbeDeck cards turn each incident into a regression test card (must-not-contain the bad output).</p>

        <h2>Optional AI root-cause draft — bring your own key</h2>
        <p className="meta">The core app never calls a model. This draft is the only AI call, it uses <b>your</b> key,
          stored only on this device, masked below, never exported or logged. There is no embedded key.
          The draft is labelled unverified and never overwrites the human root cause.</p>
        <div className="grid">
          <label>Base URL (OpenAI-compatible)<input value={baseUrl} onChange={e=>setBaseUrl(e.target.value)}/></label>
          <label>Model<input value={draftModel} onChange={e=>setDraftModel(e.target.value)} placeholder="your model id"/></label>
          <label>Your API key<input type="password" autoComplete="off" value={apiKey} onChange={e=>setApiKey(e.target.value)} placeholder="sk-… (local only)"/></label>
          <label>Price in $/1M<input type="number" step="0.01" value={priceIn} onChange={e=>setPriceIn(Number(e.target.value))}/></label>
          <label>Price out $/1M<input type="number" step="0.01" value={priceOut} onChange={e=>setPriceOut(Number(e.target.value))}/></label>
          <label>Max output tokens (hard cap)<input type="number" value={maxOutTokens} onChange={e=>setMaxOutTokens(Number(e.target.value))}/></label>
          <label>Max cost $ (hard cap)<input type="number" step="0.01" value={maxCost} onChange={e=>setMaxCost(Number(e.target.value))}/></label>
        </div>
        {estimate && selected && <p className="estimate">
          Estimate before generating: <b>1 call</b> · ~{estimate.estInputTokens} input tokens ·
          ≤{estimate.estOutputTokens} output tokens · ~${estimate.estCostUsd.toFixed(4)}
          {estimate.overCap ? ' — ⛔ over your hard cap, generation blocked.' : ' — within cap.'}
        </p>}
        <button className="primary" onClick={generateDraft}
          disabled={!selected||!apiKey||!draftModel.trim()||!estimate||estimate.overCap||draftBusy}>
          {draftBusy?'Generating…':'Generate AI draft (1 call, your key)'}
        </button>
        {draftErr && <p className="warnings">⚠ {draftErr}</p>}
        {draft && <div className="draft">
          <div className="tag repeat">AI draft — unverified</div>
          <pre>{draft}</pre>
          <p className="meta">Verify before use. This draft has not changed the human root cause.</p>
        </div>}
      </section>}

      <footer>OutputAutopsy v{APP_VERSION} · local-first, no login, zero-call core · Backend: Python FastAPI + PostgreSQL in server/</footer>
    </div>
  );
}
