import { useEffect, useMemo, useRef, useState } from 'react';
import {
  sampleState, parseImport, mergeImport, purgeSample, validateDeps, gaps, drillScore,
  compareDrills, schedule, exportBackup, importBackup, exportDrillReport, exportEvidenceReport,
  uid, num, sanitizeState, makeSnapshot, isCompletedDrill, syncActions, predictedRto,
  fetchRunbookText, diffRunbooks, redactSecrets, localDateStr, round1,
  type State, type Runbook, type Drill, type Step, type StepStatus, type ImportResult,
} from './lib';

const KEY = 'runbookrehearsal-v1';
function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { const s = sanitizeState(JSON.parse(raw)); if (s && s.runbooks.length) return s; }
  } catch { /* fall through */ }
  return sampleState();
}
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};
const fmtClock = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const confirmDestructive = (what: string) => window.confirm(`Delete ${what}? This cannot be undone (backup first if unsure).`);

export default function App() {
  const [state, setState] = useState<State>(load);
  const [selId, setSelId] = useState<string>('');
  const [tab, setTab] = useState<'steps' | 'drill' | 'history' | 'actions' | 'import'>('steps');
  const [msg, setMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [ghUrl, setGhUrl] = useState('');
  const [activeDrillId, setActiveDrillId] = useState<string>('');
  const [elapsed, setElapsed] = useState(0);
  const [compareA, setCompareA] = useState(''); const [compareB, setCompareB] = useState('');
  const timer = useRef<number | null>(null);

  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  const rb: Runbook | undefined = state.runbooks.find(r => r.id === selId) ?? state.runbooks[0];
  const drills = useMemo(() => rb ? state.drills.filter(d => d.runbookId === rb.id) : [], [state, rb]);
  const activeDrill = drills.find(d => d.id === activeDrillId);
  const hasSample = state.runbooks.some(r => r.sample);
  const actions = useMemo(() => syncActions(state), [state]);
  const openActions = actions.filter(a => a.status === 'open');

  useEffect(() => {
    if (activeDrill && !activeDrill.finishedAt) {
      timer.current = window.setInterval(() => setElapsed(e => e + 1), 1000);
      return () => { if (timer.current) clearInterval(timer.current); };
    }
  }, [activeDrillId, activeDrill?.finishedAt]);

  const updateRb = (patch: Partial<Runbook>) => {
    if (!rb) return;
    const cleanPatch = { ...patch };
    if (typeof cleanPatch.title === 'string') cleanPatch.title = redactSecrets(cleanPatch.title);
    if (typeof cleanPatch.service === 'string') cleanPatch.service = redactSecrets(cleanPatch.service);
    setState(s => {
      const base = rb.sample ? s : purgeSample(s);
      const next = { ...base, runbooks: base.runbooks.map(r => r.id === rb.id ? { ...r, ...cleanPatch, checkedAt: localDateStr() } : r) };
      return { ...next, actions: syncActions(next) };
    });
  };
  const updateStep = (id: string, patch: Partial<Step>) => {
    if (!rb) return;
    const p = { ...patch };
    for (const k of ['title', 'owner', 'verification', 'rollback', 'body'] as const)
      if (typeof p[k] === 'string') p[k] = redactSecrets(p[k] as string);
    updateRb({ steps: rb.steps.map(s => s.id === id ? { ...s, ...p } : s) });
  };
  const addRunbook = () => {
    const fresh: Runbook = {
      id: uid(), title: 'New runbook', service: '', rtoMinutes: null, rpoMinutes: null, cadenceDays: 90,
      lastDrilledAt: null, steps: [], source: 'manual', checkedAt: localDateStr(),
    };
    setState(s => { const b = purgeSample(s); return { ...b, runbooks: [...b.runbooks, fresh] }; });
    setSelId(fresh.id); setMsg('Sample cleared. New runbook created — add steps or import.');
  };
  const doPreview = (text: string) => {
    const r = parseImport(text);
    setPreview(r);
    setMsg(r.runbooks.length
      ? `Preview (${r.format}): ${r.runbooks.length} runbook(s), ${r.runbooks.reduce((a, x) => a + x.steps.length, 0)} steps, ${r.skipped} skipped${r.skipReasons.length ? ' — ' + r.skipReasons.slice(0, 5).join('; ') : ''}. Confirm to import.`
      : `No runbook parsed (${r.format}); ${r.skipped} skipped${r.skipReasons.length ? ' — ' + r.skipReasons.slice(0, 5).join('; ') : ''}. Sample kept.`);
  };
  const confirmImport = () => {
    if (!preview?.runbooks.length) return;
    const existing = rb && preview.runbooks.some(r => r.title.toLowerCase() === rb.title.toLowerCase()) ? rb : undefined;
    const diff = existing ? diffRunbooks(existing, preview.runbooks.find(r => r.title.toLowerCase() === existing.title.toLowerCase())!) : null;
    setState(s => { const next = mergeImport(s, preview.runbooks); return { ...next, actions: syncActions(next) }; });
    setSelId(preview.runbooks[0].id);
    setMsg(`Imported ${preview.runbooks.length} runbook(s) via ${preview.format}; step identity + drill history preserved on re-import. Sample purged.`
      + (diff?.stale ? ` Changes vs previous: +${diff.added.length} added, −${diff.removed.length} removed, ${diff.changed.length} changed.` : ''));
    setPreview(null); setTab('steps');
  };
  const doGithubFetch = async () => {
    setMsg('Fetching from GitHub…');
    const res = await fetchRunbookText(ghUrl);
    if (!res.ok || !res.text) { setMsg(res.error ?? 'Fetch failed — unknown.'); return; }
    const r = parseImport(res.text);
    for (const x of r.runbooks) { x.source = 'github fetch'; x.sourceUrl = res.rawUrl; x.fetchedAt = res.fetchedAt; }
    setPreview(r);
    const existing = rb && r.runbooks[0] && r.runbooks[0].title.toLowerCase() === rb.title.toLowerCase() ? rb : undefined;
    const diff = existing ? diffRunbooks(existing, r.runbooks[0]) : null;
    setMsg(`Fetched ${res.rawUrl} at ${res.fetchedAt}. Preview: ${r.runbooks.length} runbook(s), ${r.skipped} skipped.`
      + (diff ? (diff.stale ? ` Local copy is STALE: +${diff.added.length} added, −${diff.removed.length} removed, ${diff.changed.length} changed.` : ' Local copy matches fetched version.') : '')
      + ' Confirm to import.');
  };
  const startDrill = () => {
    if (!rb) return;
    const d: Drill = {
      id: uid(), runbookId: rb.id, startedAt: localDateStr(), finishedAt: null, results: {},
      source: 'drill mode', checkedAt: localDateStr(), snapshot: makeSnapshot(rb),
      wallClockMinutes: null, rpoActualMinutes: null,
    };
    setState(s => ({ ...s, drills: [...s.drills, d] }));
    setActiveDrillId(d.id); setElapsed(0); setTab('drill');
  };
  const setResult = (stepId: string, patch: Partial<Drill['results'][string]>) => {
    if (!activeDrill) return;
    const p = { ...patch };
    if (typeof p.notes === 'string') p.notes = redactSecrets(p.notes);
    if (typeof p.evidenceNote === 'string') p.evidenceNote = redactSecrets(p.evidenceNote);
    setState(s => ({
      ...s, drills: s.drills.map(d => d.id === activeDrill.id ? {
        ...d, results: { ...d.results, [stepId]: { ...(d.results[stepId] ?? { status: 'pending' as StepStatus, actualMinutes: null, notes: '' }), ...p } },
      } : d),
    }));
  };
  const finishDrill = () => {
    if (!activeDrill || !rb) return;
    const finished: Drill = { ...activeDrill, finishedAt: localDateStr(), wallClockMinutes: activeDrill.wallClockMinutes ?? round1(elapsed / 60) };
    const completed = isCompletedDrill(rb, finished);
    if (!completed && !window.confirm('This drill is incomplete (pending/skipped-only steps). Finishing it will NOT reset the drill schedule. Finish anyway?')) return;
    setState(s => {
      const next = {
        ...s,
        drills: s.drills.map(d => d.id === activeDrill.id ? finished : d),
        runbooks: completed ? s.runbooks.map(r => r.id === rb.id ? { ...r, lastDrilledAt: localDateStr() } : r) : s.runbooks,
      };
      return { ...next, actions: syncActions(next) };
    });
    setMsg(completed ? 'Drill finished, wall-clock saved, schedule reset.' : 'Incomplete drill saved — schedule NOT reset.');
  };

  const g = rb ? gaps(rb) : null;
  const dep = rb ? validateDeps(rb) : null;
  const sched = rb ? schedule(rb, state.drills) : null;
  const predicted = rb ? predictedRto(rb, state.drills) : null;
  const cmp = rb && compareA && compareB
    ? compareDrills(rb, drills.find(d => d.id === compareA), drills.find(d => d.id === compareB)) : null;

  return (
    <div className="app">
      <header className="stage">
        <div className="curtain" aria-hidden />
        <h1>🎭 RunbookRehearsal</h1>
        <p>Rehearse the disaster before it happens. Timed drills, dependency checks, RTO/RPO verdicts — rehearsal only, nothing in production is touched.</p>
        {hasSample && <div className="banner">SAMPLE runbook loaded — it clears automatically on your first real import or new runbook, and never counts in scores or schedules.</div>}
        {msg && <div className="msg" role="status">{msg}</div>}
      </header>

      <section className="bar">
        <select aria-label="Runbook" value={rb?.id ?? ''} onChange={e => { setSelId(e.target.value); setActiveDrillId(''); }}>
          {state.runbooks.map(r => <option key={r.id} value={r.id}>{r.title}{r.sample ? ' (SAMPLE)' : ''}</option>)}
        </select>
        <button onClick={addRunbook}>+ New runbook</button>
        <button onClick={() => download('runbookrehearsal-backup.json', exportBackup(state))}>Backup</button>
        <label className="filebtn">Restore
          <input type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; if (!f) return;
            if (!window.confirm('Restore backup? Current local data will be replaced.')) return;
            try { const s = importBackup(await f.text()); setState({ ...s, actions: syncActions(s) }); setSelId(s.runbooks[0]?.id ?? ''); setMsg('Backup restored.'); }
            catch { setMsg('Restore failed: not a valid backup. Nothing changed.'); }
          }} />
        </label>
        {hasSample && <button onClick={() => { if (confirmDestructive('the sample')) { setState(s => purgeSample(s)); setMsg('Sample cleared.'); } }}>Clear sample</button>}
      </section>

      {!rb && <main className="empty"><h2>No runbooks yet</h2><p>That is unknown readiness, not zero. Create one or import Markdown / JSON / CSV.</p><button onClick={addRunbook}>Create runbook</button></main>}

      {rb && g && dep && sched && predicted && (
        <main>
          <section className="cards">
            <div className="card"><span>Readiness</span><strong>{g.readiness === null ? 'unknown' : `${g.readiness}/100`}</strong><small>{g.deductions.join('; ') || 'No deductions'}</small></div>
            <div className="card"><span>Expected critical path</span><strong>{g.expectedCritical === null ? 'unknown' : `${g.expectedCritical} min`}</strong>
              <small>RTO {rb.rtoMinutes === null ? 'unknown' : `${rb.rtoMinutes} min`}{g.rtoFeasible === false ? ' — INFEASIBLE on paper' : ''} · RPO {rb.rpoMinutes === null ? 'unknown' : `${rb.rpoMinutes} min`} · step-sum {g.expectedTotal === null ? 'unknown' : `${g.expectedTotal} min`}</small></div>
            <div className="card"><span>Predicted RTO (measured)</span><strong>{predicted.minutes === null ? 'unknown' : `${predicted.minutes} min`}</strong>
              <small>{predicted.measuredSteps} step(s) from past drills{predicted.path.length ? ` · ${predicted.path.join(' → ')}` : ''}</small></div>
            <div className="card"><span>Drill schedule</span><strong className={sched.status}>{sched.future ? 'future-dated!' : sched.status}</strong><small>Last completed {sched.lastDrilled ?? 'never'} · due {sched.due ?? 'unknown'}{sched.overdueDays ? ` · ${sched.overdueDays}d overdue` : ''}</small></div>
            <div className="card"><span>Dependencies</span><strong>{dep.cycles.length ? 'cycle!' : dep.missing.length ? `${dep.missing.length} missing` : 'ok'}</strong><small>{dep.order ? 'Valid execution order' : 'Fix deps before drilling'}</small></div>
            <div className="card"><span>Open action items</span><strong>{openActions.length}</strong><small>Gaps + fail/blocked; close only when a later drill passes the step</small></div>
          </section>

          <nav className="tabs">
            {(['steps', 'drill', 'history', 'actions', 'import'] as const).map(t =>
              <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'steps' ? 'Steps & gaps' : t === 'drill' ? '🎬 Drill mode' : t === 'history' ? 'History' : t === 'actions' ? `Action items (${openActions.length})` : 'Import'}</button>)}
          </nav>

          {tab === 'steps' && (
            <section>
              <div className="grid2">
                <label>Title<input value={rb.title} onChange={e => updateRb({ title: e.target.value })} /></label>
                <label>Service<input value={rb.service} onChange={e => updateRb({ service: e.target.value })} /></label>
                <label>RTO (minutes)<input type="number" value={rb.rtoMinutes ?? ''} placeholder="unknown" onChange={e => updateRb({ rtoMinutes: num(e.target.value) })} /></label>
                <label>RPO (minutes)<input type="number" value={rb.rpoMinutes ?? ''} placeholder="unknown" onChange={e => updateRb({ rpoMinutes: num(e.target.value) })} /></label>
                <label>Drill cadence (days)<input type="number" value={rb.cadenceDays ?? ''} placeholder="unknown" onChange={e => updateRb({ cadenceDays: num(e.target.value) })} /></label>
              </div>
              <p className="prov">Source: {rb.source} · checked {rb.checkedAt}{rb.sourceUrl ? ` · ${rb.sourceUrl}` : ''}{rb.fetchedAt ? ` · fetched ${rb.fetchedAt}` : ''}{rb.sample ? ' · SAMPLE' : ''}</p>
              {(g.noOwner.length || g.noVerification.length || g.noRollback.length || g.rtoFeasible === false) ? (
                <div className="gaps">
                  {g.noOwner.length > 0 && <p>⚠ No owner: {g.noOwner.join(', ')}</p>}
                  {g.noVerification.length > 0 && <p>⚠ No verification: {g.noVerification.join(', ')}</p>}
                  {g.noRollback.length > 0 && <p>⚠ No rollback: {g.noRollback.join(', ')}</p>}
                  {g.rtoFeasible === false && <p>⛔ Expected critical path {g.expectedCritical} min exceeds RTO {rb.rtoMinutes} min — infeasible before drilling.</p>}
                  {dep.missing.map((m, i) => <p key={i}>⚠ {m.step} depends on missing “{m.dep}”</p>)}
                  {dep.selfDeps.map((t, i) => <p key={i}>⛔ {t} depends on itself</p>)}
                  {dep.cycles.map((c, i) => <p key={i}>⛔ Cycle: {c.join(' → ')}</p>)}
                </div>
              ) : <p className="ok">No owner/verification/rollback gaps.</p>}
              {rb.steps.map((s, i) => (
                <article className="step" key={s.id}>
                  <div className="stephead"><span className="num">{i + 1}</span>
                    <input aria-label="Step title" value={s.title} onChange={e => updateStep(s.id, { title: e.target.value })} />
                    <button aria-label="Delete step" onClick={() => { if (confirmDestructive(`step "${s.title}"`)) updateRb({ steps: rb.steps.filter(x => x.id !== s.id) }); }}>✕</button>
                  </div>
                  {s.dependsOn.length > 0 && <div className="chips">{s.dependsOn.map(d => {
                    const depStep = rb.steps.find(x => x.id === d);
                    return <span key={d} className={depStep ? 'chip' : 'chip bad'}>⛓ {depStep?.title ?? `missing: ${d}`}
                      <button aria-label="Remove dependency" onClick={() => updateStep(s.id, { dependsOn: s.dependsOn.filter(x => x !== d) })}>✕</button></span>;
                  })}</div>}
                  {s.body && <pre className="body">{s.body}</pre>}
                  <div className="grid3">
                    <label>Owner<input value={s.owner} placeholder="unknown" onChange={e => updateStep(s.id, { owner: e.target.value })} /></label>
                    <label>Expected min<input type="number" value={s.expectedMinutes ?? ''} placeholder="unknown" onChange={e => updateStep(s.id, { expectedMinutes: num(e.target.value) })} /></label>
                    <label>Add dependency
                      <select value="" onChange={e => { if (e.target.value && !s.dependsOn.includes(e.target.value)) updateStep(s.id, { dependsOn: [...s.dependsOn, e.target.value] }); }}>
                        <option value="">Choose step…</option>
                        {rb.steps.filter(x => x.id !== s.id).map(x => <option key={x.id} value={x.id}>{x.title}</option>)}
                      </select></label>
                    <label>Verification<input value={s.verification} placeholder="how do you know it worked?" onChange={e => updateStep(s.id, { verification: e.target.value })} /></label>
                    <label>Rollback<input value={s.rollback} placeholder="how to undo" onChange={e => updateStep(s.id, { rollback: e.target.value })} /></label>
                    <label>Instructions / commands<textarea rows={2} value={s.body ?? ''} onChange={e => updateStep(s.id, { body: e.target.value })} /></label>
                  </div>
                </article>
              ))}
              <button onClick={() => updateRb({ steps: [...rb.steps, { id: uid(), title: 'New step', owner: '', expectedMinutes: null, dependsOn: [], verification: '', rollback: '' }] })}>+ Add step</button>
            </section>
          )}

          {tab === 'drill' && (
            <section>
              {!activeDrill && <div className="empty"><p>Start a timed rehearsal. Skipped steps make the drill incomplete — never a pass. Wall-clock time is saved and judged against RTO.</p><button className="big" onClick={startDrill}>▶ Start drill</button></div>}
              {activeDrill && (
                <>
                  <div className="timer" aria-live="polite">⏱ {fmtClock(elapsed)} <small>expected critical path {g.expectedCritical === null ? 'unknown' : `${g.expectedCritical} min`} · RTO {rb.rtoMinutes ?? 'unknown'} min · RPO {rb.rpoMinutes ?? 'unknown'} min</small></div>
                  {(activeDrill.snapshot?.steps ?? rb.steps).map((s, i) => {
                    const r = activeDrill.results[s.id];
                    return (
                      <article className={`step drillstep ${r?.status ?? 'pending'}`} key={s.id}>
                        <div className="stephead"><span className="num">{i + 1}</span><strong>{s.title}</strong>
                          <small>{s.owner || 'no owner'} · expected {s.expectedMinutes ?? 'unknown'} min</small></div>
                        {s.body && <pre className="body">{s.body}</pre>}
                        {s.verification && <p className="verify">Verify: {s.verification}</p>}
                        <div className="row">
                          {(['pass', 'fail', 'blocked', 'skip'] as StepStatus[]).map(st =>
                            <button key={st} className={r?.status === st ? `on ${st}` : ''} onClick={() => setResult(s.id, { status: st, evidenceAt: r?.evidenceAt ?? new Date().toISOString() })}>{st}</button>)}
                          <label>Actual min<input type="number" value={r?.actualMinutes ?? ''} placeholder="unknown"
                            onChange={e => setResult(s.id, { actualMinutes: num(e.target.value) })} /></label>
                          <input aria-label="Notes" placeholder="Notes" value={r?.notes ?? ''} onChange={e => setResult(s.id, { notes: e.target.value })} />
                        </div>
                        <div className="row">
                          <input aria-label="Evidence note" placeholder="Evidence (what proved it?)" value={r?.evidenceNote ?? ''} onChange={e => setResult(s.id, { evidenceNote: e.target.value })} />
                          <input aria-label="Evidence URL" placeholder="Evidence URL (https://…)" value={r?.evidenceUrl ?? ''} onChange={e => setResult(s.id, { evidenceUrl: e.target.value })} />
                        </div>
                      </article>
                    );
                  })}
                  <div className="grid2">
                    <label>Wall-clock minutes (blank = timer)<input type="number" value={activeDrill.wallClockMinutes ?? ''} placeholder={String(round1(elapsed / 60))}
                      onChange={e => setState(s => ({ ...s, drills: s.drills.map(d => d.id === activeDrill.id ? { ...d, wallClockMinutes: num(e.target.value) } : d) }))} /></label>
                    <label>Observed data-loss window / RPO actual (minutes)<input type="number" value={activeDrill.rpoActualMinutes ?? ''} placeholder="unknown"
                      onChange={e => setState(s => ({ ...s, drills: s.drills.map(d => d.id === activeDrill.id ? { ...d, rpoActualMinutes: num(e.target.value) } : d) }))} /></label>
                  </div>
                  {(() => { const sc = drillScore(rb, activeDrill); return (
                    <div className="verdict"><strong>{sc.verdict}</strong> · pass {sc.pass} fail {sc.fail} blocked {sc.blocked} skip {sc.skip} pending {sc.pending} of {sc.total} ·
                      pass rate {sc.passRate === null ? 'unknown' : `${sc.passRate}%`} · wall-clock {sc.wallClockMinutes === null ? 'unknown' : `${sc.wallClockMinutes} min`} · RTO {sc.rto} · RPO {sc.rpo}</div>); })()}
                  <div className="row">
                    {!activeDrill.finishedAt && <button className="big" onClick={finishDrill}>Finish drill</button>}
                    <button onClick={() => download(`drill-report-${rb.id}.md`, exportDrillReport(rb, activeDrill))}>Export drill report (.md)</button>
                    <button onClick={() => download(`evidence-report-${rb.id}.md`, exportEvidenceReport(rb, activeDrill))}>Export evidence report (.md)</button>
                  </div>
                </>
              )}
            </section>
          )}

          {tab === 'history' && (
            <section>
              {drills.length === 0 && <p className="empty">No drills yet — readiness over time is unknown, not zero.</p>}
              {drills.map(d => { const sc = drillScore(rb, d); return (
                <article className="step" key={d.id}>
                  <strong>{d.startedAt}</strong>{d.sample ? ' (SAMPLE)' : ''}{isCompletedDrill(rb, d) ? '' : ' · incomplete'} — {sc.verdict} · pass rate {sc.passRate === null ? 'unknown' : `${sc.passRate}%`} ·
                  wall-clock {sc.wallClockMinutes === null ? 'unknown' : `${sc.wallClockMinutes} min`} · RTO {sc.rto} · RPO {sc.rpo}
                  <div className="row">
                    <button onClick={() => { setActiveDrillId(d.id); setTab('drill'); }}>Open</button>
                    <button onClick={() => download(`drill-report-${d.id}.md`, exportDrillReport(rb, d))}>Report</button>
                    <button onClick={() => download(`evidence-report-${d.id}.md`, exportEvidenceReport(rb, d))}>Evidence</button>
                    <button onClick={() => { if (confirmDestructive('this drill record')) setState(s => ({ ...s, drills: s.drills.filter(x => x.id !== d.id) })); }}>Delete</button>
                  </div>
                </article>); })}
              {drills.length >= 2 && (
                <div className="compare">
                  <h3>Compare drills</h3>
                  <select aria-label="Earlier drill" value={compareA} onChange={e => setCompareA(e.target.value)}>
                    <option value="">Earlier…</option>{drills.map(d => <option key={d.id} value={d.id}>{d.startedAt}{d.sample ? ' SAMPLE' : ''}</option>)}
                  </select>
                  <select aria-label="Later drill" value={compareB} onChange={e => setCompareB(e.target.value)}>
                    <option value="">Later…</option>{drills.map(d => <option key={d.id} value={d.id}>{d.startedAt}{d.sample ? ' SAMPLE' : ''}</option>)}
                  </select>
                  {cmp && <p>Improved: {cmp.improved.join(', ') || 'none'} · Regressed: {cmp.regressed.join(', ') || 'none'} ·
                    Duration delta: {cmp.durationDelta === null ? 'unknown' : `${cmp.durationDelta > 0 ? '+' : ''}${cmp.durationDelta} min`}</p>}
                </div>
              )}
            </section>
          )}

          {tab === 'actions' && (
            <section>
              {actions.length === 0 && <p className="empty">No action items — no gaps, no fail/blocked steps in the latest completed drill.</p>}
              {actions.map(a => (
                <article className="step" key={a.id}>
                  <strong>{a.status === 'closed' ? '✅' : '🔧'} {a.stepTitle}</strong> — {a.kind} · owner {a.owner} · created {a.createdAt} · due {a.dueAt}
                  {a.status === 'closed' ? ` · closed ${a.closedAt ?? ''} (later drill passed it)` : ' · closes only when a later completed drill passes this step'}
                  <div className="row">
                    <label>Owner<input value={a.owner} onChange={e => setState(s => ({ ...s, actions: (s.actions ?? actions).map(x => x.id === a.id ? { ...x, owner: redactSecrets(e.target.value) } : x) }))} /></label>
                    <label>Due<input type="date" value={a.dueAt} onChange={e => setState(s => ({ ...s, actions: (s.actions ?? actions).map(x => x.id === a.id ? { ...x, dueAt: e.target.value } : x) }))} /></label>
                  </div>
                </article>
              ))}
            </section>
          )}

          {tab === 'import' && (
            <section>
              <p>Paste a runbook as <strong>Markdown</strong> (frontmatter, # title, ## steps, **Owner:** lines, tables, code fences kept as commands),
                <strong> JSON</strong>, or <strong>CSV/TSV/semicolon</strong>. Preview shows skipped rows + reasons before anything changes.
                Re-import preserves step identity and drill history.</p>
              <textarea rows={12} value={importText} onChange={e => setImportText(e.target.value)} placeholder={'---\ntitle: DB failover\nrto: 1h\nrpo: 15m\n---\n## Declare incident\n- **Owner:** Lead\n- Expected: 5m'} />
              <div className="row">
                <button className="big" onClick={() => doPreview(importText)}>Preview import</button>
                <label className="filebtn">Import file
                  <input type="file" accept=".md,.json,.csv,.tsv,.txt" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) doPreview(await f.text()); }} />
                </label>
              </div>
              <div className="row">
                <input aria-label="GitHub runbook URL" placeholder="Public GitHub file URL (github.com/owner/repo/blob/main/runbook.md)" value={ghUrl} onChange={e => setGhUrl(e.target.value)} />
                <button onClick={doGithubFetch}>Fetch from GitHub</button>
              </div>
              {preview && preview.runbooks.length > 0 && (
                <div className="verdict">
                  <strong>Preview ({preview.format})</strong>: {preview.runbooks.map(r => `${r.title} (${r.steps.length} steps)`).join(', ')} · {preview.skipped} skipped
                  {preview.skipReasons.length > 0 && <ul>{preview.skipReasons.slice(0, 10).map((r, i) => <li key={i}>{r}</li>)}</ul>}
                  <div className="row">
                    <button className="big" onClick={confirmImport}>Confirm import</button>
                    <button onClick={() => setPreview(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </section>
          )}
        </main>
      )}
      <footer>RunbookRehearsal v0.2.0 · local-first · rehearsal only — never touches production · unknown is never pass/fail/0 · skip is never a pass</footer>
    </div>
  );
}
