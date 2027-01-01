import { useEffect, useMemo, useRef, useState } from 'react';
import {
  sampleState, parseImport, mergeImport, purgeSample, validateDeps, gaps, drillScore,
  compareDrills, schedule, exportBackup, importBackup, exportDrillReport, uid, num,
  type State, type Runbook, type Drill, type Step, type StepStatus,
} from './lib';

const KEY = 'runbookrehearsal-v1';
function load(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { const s = JSON.parse(raw); if (Array.isArray(s.runbooks)) return s; }
  } catch { /* fall through */ }
  return sampleState();
}
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};
const fmtClock = (sec: number) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

export default function App() {
  const [state, setState] = useState<State>(load);
  const [selId, setSelId] = useState<string>('');
  const [tab, setTab] = useState<'steps' | 'drill' | 'history' | 'import'>('steps');
  const [msg, setMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [activeDrillId, setActiveDrillId] = useState<string>('');
  const [elapsed, setElapsed] = useState(0);
  const [compareA, setCompareA] = useState(''); const [compareB, setCompareB] = useState('');
  const timer = useRef<number | null>(null);

  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(state)); }, [state]);
  const rb: Runbook | undefined = state.runbooks.find(r => r.id === selId) ?? state.runbooks[0];
  const drills = useMemo(() => rb ? state.drills.filter(d => d.runbookId === rb.id) : [], [state, rb]);
  const activeDrill = drills.find(d => d.id === activeDrillId);
  const hasSample = state.runbooks.some(r => r.sample);

  useEffect(() => {
    if (activeDrill && !activeDrill.finishedAt) {
      timer.current = window.setInterval(() => setElapsed(e => e + 1), 1000);
      return () => { if (timer.current) clearInterval(timer.current); };
    }
  }, [activeDrillId, activeDrill?.finishedAt]);

  const updateRb = (patch: Partial<Runbook>) => {
    if (!rb) return;
    setState(s => {
      const base = rb.sample ? s : purgeSample(s);
      return { ...base, runbooks: base.runbooks.map(r => r.id === rb.id ? { ...r, ...patch, checkedAt: new Date().toISOString().slice(0, 10) } : r) };
    });
  };
  const updateStep = (id: string, patch: Partial<Step>) => {
    if (!rb) return;
    updateRb({ steps: rb.steps.map(s => s.id === id ? { ...s, ...patch } : s) });
  };
  const addRunbook = () => {
    const fresh: Runbook = {
      id: uid(), title: 'New runbook', service: '', rtoMinutes: null, cadenceDays: 90,
      lastDrilledAt: null, steps: [], source: 'manual', checkedAt: new Date().toISOString().slice(0, 10),
    };
    setState(s => ({ ...purgeSample(s), runbooks: [...purgeSample(s).runbooks, fresh] }));
    setSelId(fresh.id); setMsg('Sample cleared. New runbook created — add steps or import.');
  };
  const doImport = (text: string) => {
    const r = parseImport(text);
    if (!r.runbooks.length) { setMsg(`No runbook parsed (${r.format}); ${r.skipped} rows skipped. Sample kept.`); return; }
    setState(s => mergeImport(s, r.runbooks));
    setSelId(r.runbooks[0].id);
    setMsg(`Imported ${r.runbooks.length} runbook(s) via ${r.format}, ${r.runbooks.reduce((a, x) => a + x.steps.length, 0)} steps, ${r.skipped} skipped. Sample purged.`);
    setTab('steps');
  };
  const startDrill = () => {
    if (!rb) return;
    const d: Drill = {
      id: uid(), runbookId: rb.id, startedAt: new Date().toISOString().slice(0, 10),
      finishedAt: null, results: {}, source: 'drill mode', checkedAt: new Date().toISOString().slice(0, 10),
    };
    setState(s => ({ ...s, drills: [...s.drills, d] }));
    setActiveDrillId(d.id); setElapsed(0); setTab('drill');
  };
  const setResult = (stepId: string, patch: Partial<{ status: StepStatus; actualMinutes: number | null; notes: string }>) => {
    if (!activeDrill) return;
    setState(s => ({
      ...s, drills: s.drills.map(d => d.id === activeDrill.id ? {
        ...d, results: { ...d.results, [stepId]: { ...(d.results[stepId] ?? { status: 'pending' as StepStatus, actualMinutes: null, notes: '' }), ...patch } },
      } : d),
    }));
  };
  const finishDrill = () => {
    if (!activeDrill || !rb) return;
    setState(s => ({
      ...s,
      drills: s.drills.map(d => d.id === activeDrill.id ? { ...d, finishedAt: new Date().toISOString().slice(0, 10) } : d),
      runbooks: s.runbooks.map(r => r.id === rb.id ? { ...r, lastDrilledAt: new Date().toISOString().slice(0, 10) } : r),
    }));
    setMsg('Drill finished and saved to history.');
  };

  const g = rb ? gaps(rb) : null;
  const dep = rb ? validateDeps(rb) : null;
  const sched = rb ? schedule(rb, state.drills) : null;
  const cmp = rb && compareA && compareB
    ? compareDrills(rb, drills.find(d => d.id === compareA)!, drills.find(d => d.id === compareB)!) : null;

  return (
    <div className="app">
      <header className="stage">
        <div className="curtain" aria-hidden />
        <h1>🎭 RunbookRehearsal</h1>
        <p>Rehearse the disaster before it happens. Timed drills, dependency checks, RTO verdicts — rehearsal only, nothing in production is touched.</p>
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
            try { const s = importBackup(await f.text()); setState(s); setSelId(s.runbooks[0]?.id ?? ''); setMsg('Backup restored.'); }
            catch { setMsg('Restore failed: not a valid backup. Nothing changed.'); }
          }} />
        </label>
        {hasSample && <button onClick={() => { setState(s => purgeSample(s)); setMsg('Sample cleared.'); }}>Clear sample</button>}
      </section>

      {!rb && <main className="empty"><h2>No runbooks yet</h2><p>That is unknown readiness, not zero. Create one or import Markdown / JSON / CSV.</p><button onClick={addRunbook}>Create runbook</button></main>}

      {rb && g && dep && sched && (
        <main>
          <section className="cards">
            <div className="card"><span>Readiness</span><strong>{g.readiness === null ? 'unknown' : `${g.readiness}/100`}</strong><small>{g.deductions.join('; ') || 'No deductions'}</small></div>
            <div className="card"><span>Expected total</span><strong>{g.expectedTotal === null ? 'unknown' : `${g.expectedTotal} min`}</strong><small>RTO {rb.rtoMinutes === null ? 'unknown' : `${rb.rtoMinutes} min`}</small></div>
            <div className="card"><span>Drill schedule</span><strong className={sched.status}>{sched.status}</strong><small>Last {sched.lastDrilled ?? 'never'} · due {sched.due ?? 'unknown'}{sched.overdueDays ? ` · ${sched.overdueDays}d overdue` : ''}</small></div>
            <div className="card"><span>Dependencies</span><strong>{dep.cycles.length ? 'cycle!' : dep.missing.length ? `${dep.missing.length} missing` : 'ok'}</strong><small>{dep.order ? 'Valid execution order' : 'Fix deps before drilling'}</small></div>
          </section>

          <nav className="tabs">
            {(['steps', 'drill', 'history', 'import'] as const).map(t =>
              <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'steps' ? 'Steps & gaps' : t === 'drill' ? '🎬 Drill mode' : t === 'history' ? 'History' : 'Import'}</button>)}
          </nav>

          {tab === 'steps' && (
            <section>
              <div className="grid2">
                <label>Title<input value={rb.title} onChange={e => updateRb({ title: e.target.value })} /></label>
                <label>Service<input value={rb.service} onChange={e => updateRb({ service: e.target.value })} /></label>
                <label>RTO (minutes)<input type="number" value={rb.rtoMinutes ?? ''} placeholder="unknown" onChange={e => updateRb({ rtoMinutes: num(e.target.value) })} /></label>
                <label>Drill cadence (days)<input type="number" value={rb.cadenceDays ?? ''} placeholder="unknown" onChange={e => updateRb({ cadenceDays: num(e.target.value) })} /></label>
              </div>
              <p className="prov">Source: {rb.source} · checked {rb.checkedAt}{rb.sample ? ' · SAMPLE' : ''}</p>
              {(g.noOwner.length || g.noVerification.length || g.noRollback.length) ? (
                <div className="gaps">
                  {g.noOwner.length > 0 && <p>⚠ No owner: {g.noOwner.join(', ')}</p>}
                  {g.noVerification.length > 0 && <p>⚠ No verification: {g.noVerification.join(', ')}</p>}
                  {g.noRollback.length > 0 && <p>⚠ No rollback: {g.noRollback.join(', ')}</p>}
                  {dep.missing.map((m, i) => <p key={i}>⚠ {m.step} depends on missing “{m.dep}”</p>)}
                  {dep.cycles.map((c, i) => <p key={i}>⛔ Cycle: {c.join(' → ')}</p>)}
                </div>
              ) : <p className="ok">No owner/verification/rollback gaps.</p>}
              {rb.steps.map((s, i) => (
                <article className="step" key={s.id}>
                  <div className="stephead"><span className="num">{i + 1}</span>
                    <input aria-label="Step title" value={s.title} onChange={e => updateStep(s.id, { title: e.target.value })} />
                    <button aria-label="Delete step" onClick={() => updateRb({ steps: rb.steps.filter(x => x.id !== s.id) })}>✕</button>
                  </div>
                  <div className="grid3">
                    <label>Owner<input value={s.owner} placeholder="unknown" onChange={e => updateStep(s.id, { owner: e.target.value })} /></label>
                    <label>Expected min<input type="number" value={s.expectedMinutes ?? ''} placeholder="unknown" onChange={e => updateStep(s.id, { expectedMinutes: num(e.target.value) })} /></label>
                    <label>Depends on (titles, comma-sep)<input value={s.dependsOn.map(d => rb.steps.find(x => x.id === d)?.title ?? d).join(', ')}
                      onChange={e => updateStep(s.id, { dependsOn: e.target.value.split(',').map(x => x.trim()).filter(Boolean).map(x => rb.steps.find(y => y.title.toLowerCase() === x.toLowerCase())?.id ?? x) })} /></label>
                    <label>Verification<input value={s.verification} placeholder="how do you know it worked?" onChange={e => updateStep(s.id, { verification: e.target.value })} /></label>
                    <label>Rollback<input value={s.rollback} placeholder="how to undo" onChange={e => updateStep(s.id, { rollback: e.target.value })} /></label>
                  </div>
                </article>
              ))}
              <button onClick={() => updateRb({ steps: [...rb.steps, { id: uid(), title: 'New step', owner: '', expectedMinutes: null, dependsOn: [], verification: '', rollback: '' }] })}>+ Add step</button>
            </section>
          )}

          {tab === 'drill' && (
            <section>
              {!activeDrill && <div className="empty"><p>Start a timed rehearsal. Mark each step pass / fail / blocked / skip with actual minutes.</p><button className="big" onClick={startDrill}>▶ Start drill</button></div>}
              {activeDrill && (
                <>
                  <div className="timer" aria-live="polite">⏱ {fmtClock(elapsed)} <small>expected {g.expectedTotal === null ? 'unknown' : `${g.expectedTotal} min`} · RTO {rb.rtoMinutes ?? 'unknown'} min</small></div>
                  {rb.steps.map((s, i) => {
                    const r = activeDrill.results[s.id];
                    return (
                      <article className={`step drillstep ${r?.status ?? 'pending'}`} key={s.id}>
                        <div className="stephead"><span className="num">{i + 1}</span><strong>{s.title}</strong>
                          <small>{s.owner || 'no owner'} · expected {s.expectedMinutes ?? 'unknown'} min</small></div>
                        {s.verification && <p className="verify">Verify: {s.verification}</p>}
                        <div className="row">
                          {(['pass', 'fail', 'blocked', 'skip'] as StepStatus[]).map(st =>
                            <button key={st} className={r?.status === st ? `on ${st}` : ''} onClick={() => setResult(s.id, { status: st })}>{st}</button>)}
                          <label>Actual min<input type="number" value={r?.actualMinutes ?? ''} placeholder="unknown"
                            onChange={e => setResult(s.id, { actualMinutes: num(e.target.value) })} /></label>
                          <input aria-label="Notes" placeholder="Notes" value={r?.notes ?? ''} onChange={e => setResult(s.id, { notes: e.target.value })} />
                        </div>
                      </article>
                    );
                  })}
                  {(() => { const sc = drillScore(rb, activeDrill); return (
                    <div className="verdict"><strong>{sc.verdict}</strong> · pass {sc.pass} fail {sc.fail} blocked {sc.blocked} skip {sc.skip} pending {sc.pending} ·
                      pass rate {sc.passRate === null ? 'unknown' : `${sc.passRate}%`} · actual {sc.actualTotal === null ? 'unknown' : `${sc.actualTotal} min`} · RTO {sc.rto}</div>); })()}
                  <div className="row">
                    {!activeDrill.finishedAt && <button className="big" onClick={finishDrill}>Finish drill</button>}
                    <button onClick={() => download(`drill-report-${rb.id}.md`, exportDrillReport(rb, activeDrill))}>Export drill report (.md)</button>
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
                  <strong>{d.startedAt}</strong>{d.sample ? ' (SAMPLE)' : ''} — {sc.verdict} · pass rate {sc.passRate === null ? 'unknown' : `${sc.passRate}%`} ·
                  actual {sc.actualTotal === null ? 'unknown' : `${sc.actualTotal} min`} · RTO {sc.rto}
                  <div className="row">
                    <button onClick={() => { setActiveDrillId(d.id); setTab('drill'); }}>Open</button>
                    <button onClick={() => download(`drill-report-${d.id}.md`, exportDrillReport(rb, d))}>Report</button>
                    <button onClick={() => setState(s => ({ ...s, drills: s.drills.filter(x => x.id !== d.id) }))}>Delete</button>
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

          {tab === 'import' && (
            <section>
              <p>Paste a runbook as <strong>Markdown</strong> (# title, ## steps, Owner:/Expected:/Verify:/Rollback:/Depends on: lines),
                <strong> JSON</strong> ({`{title, rtoMinutes, steps:[{title,owner,expectedMinutes,dependsOn,verification,rollback}]}`}),
                or <strong>CSV</strong> (runbook,step,owner,expected,verify,rollback). Bad rows are counted, duplicates deduped, sample purged.</p>
              <textarea rows={12} value={importText} onChange={e => setImportText(e.target.value)} placeholder="# DB failover&#10;RTO: 1h&#10;## Declare incident&#10;- Owner: Lead&#10;- Expected: 5m" />
              <div className="row">
                <button className="big" onClick={() => doImport(importText)}>Import</button>
                <label className="filebtn">Import file
                  <input type="file" accept=".md,.json,.csv,.txt" hidden onChange={async e => { const f = e.target.files?.[0]; if (f) doImport(await f.text()); }} />
                </label>
              </div>
            </section>
          )}
        </main>
      )}
      <footer>RunbookRehearsal v0.1.0 · local-first · rehearsal only — never touches production · unknown is never pass/fail/0</footer>
    </div>
  );
}
