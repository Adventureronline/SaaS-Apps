import { useEffect, useMemo, useRef, useState } from 'react';
import { addRelease, assess, compareReleases, exportBackup, freezeIcs, goNoGoBrief,
  importBackup, itemState, localToday, mergeImport, metrics, nowIso, parseImport,
  realReleases, sampleState, sanitizeState, signoff, templateItems, uid,
  type Item, type Release, type State, type Status } from './lib';

const KEY = 'readinessdeck-v1';
function load(): State {
  try { const raw = localStorage.getItem(KEY); return raw ? sanitizeState(JSON.parse(raw)) : sampleState(); }
  catch { return sampleState(); }
}
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};
const VERDICT_ICON = { GO: '🟢 GO', 'NO-GO': '🔴 NO-GO', 'INSUFFICIENT EVIDENCE': '🟡 INSUFFICIENT EVIDENCE' } as const;

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [selId, setSelId] = useState<string | null>(null);
  const [cmpId, setCmpId] = useState('');
  const [relForm, setRelForm] = useState({ name: '', version: '', owner: '', freezeAt: '', targetAt: '' });
  const [editItem, setEditItem] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState({ title: '', critical: false, status: 'unknown' as Status,
    owner: '', evidenceUrl: '', evidenceExpiresAt: '', dueAt: '', waiverReason: '', waiverApprover: '' });
  const [signForm, setSignForm] = useState({ by: '', role: '', decision: 'GO' as 'GO' | 'NO-GO', note: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { setMsg('⚠ Storage full — export a backup now.'); }
  }, [state]);

  const now = useMemo(() => new Date(), [state]);
  const m = metrics(state, now);
  const hasSample = state.releases.some(r => r.sample);
  const sel = state.releases.find(r => r.id === selId) ?? state.releases[0];
  const a = sel ? assess(sel, now) : null;
  const cmp = state.releases.find(r => r.id === cmpId);
  const updateSel = (fn: (r: Release) => Release) =>
    setState(s => ({ releases: s.releases.map(r => r.id === sel?.id ? fn(r) : r) }));

  async function onImport(file: File) {
    const r = parseImport(await file.text(), `import:${file.name}`);
    if (!r.releases.length) { setMsg(`Nothing imported. Skipped ${r.skipped}. ${r.reasons.slice(0, 3).join('; ')}`); return; }
    const { state: next, added, updated } = mergeImport(state, r.releases);
    setState(next); setSelId(next.releases[0]?.id ?? null);
    setMsg(`Imported ${r.releases.length} release(s): ${added} new, ${updated} updated, skipped ${r.skipped}, duplicates ${r.duplicates}, secrets redacted ${r.redacted}.${hasSample ? ' SAMPLE purged.' : ''} ${r.reasons.slice(0, 3).join('; ')}`);
  }
  function submitRelease(e: React.FormEvent) {
    e.preventDefault();
    if (!relForm.name.trim()) { setMsg('Release name required.'); return; }
    const rel: Release = { id: uid(), name: relForm.name.trim(), version: relForm.version.trim(),
      owner: relForm.owner.trim(),
      freezeAt: relForm.freezeAt ? new Date(relForm.freezeAt).toISOString() : null,
      targetAt: relForm.targetAt ? new Date(relForm.targetAt).toISOString() : null,
      items: templateItems('manual'), signoffs: [], source: 'manual', checkedAt: nowIso() };
    setState(s => addRelease(s, rel)); setSelId(rel.id);
    setMsg(`Created ${rel.name} ${rel.version} with the 8-check template (all unknown — never ready until checked)${hasSample ? ' — SAMPLE purged' : ''}.`);
    setRelForm({ name: '', version: '', owner: '', freezeAt: '', targetAt: '' });
  }
  function submitItem(e: React.FormEvent) {
    e.preventDefault(); if (!sel) return;
    if (sel.sample) { setMsg('SAMPLE is read-only — import or create a real release.'); return; }
    if (!itemForm.title.trim()) { setMsg('Check title required.'); return; }
    if (itemForm.status === 'waived' && (!itemForm.waiverReason.trim() || !itemForm.waiverApprover.trim()))
      setMsg('⚠ Waiver without reason + approver is invalid and will block GO.');
    const base: Item = { id: editItem ?? uid(),
      key: itemForm.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      title: itemForm.title.trim(), critical: itemForm.critical, status: itemForm.status,
      owner: itemForm.owner.trim(), evidenceUrl: itemForm.evidenceUrl.trim(),
      evidenceAt: itemForm.status === 'pass' ? nowIso() : null,
      evidenceExpiresAt: itemForm.evidenceExpiresAt ? new Date(itemForm.evidenceExpiresAt).toISOString() : null,
      dueAt: itemForm.dueAt ? new Date(itemForm.dueAt).toISOString() : null,
      waiverReason: itemForm.waiverReason.trim(), waiverApprover: itemForm.waiverApprover.trim(),
      notes: '', source: 'manual', checkedAt: nowIso() };
    updateSel(r => ({ ...r, items: editItem
      ? r.items.map(i => i.id === editItem ? { ...base, key: i.key, evidenceAt: base.evidenceAt ?? i.evidenceAt } : i)
      : [...r.items, base] }));
    setEditItem(null);
    setItemForm({ title: '', critical: false, status: 'unknown', owner: '', evidenceUrl: '',
      evidenceExpiresAt: '', dueAt: '', waiverReason: '', waiverApprover: '' });
  }
  function startEdit(it: Item) {
    if (sel?.sample) { setMsg('SAMPLE is read-only.'); return; }
    setEditItem(it.id);
    setItemForm({ title: it.title, critical: it.critical, status: it.status, owner: it.owner,
      evidenceUrl: it.evidenceUrl, evidenceExpiresAt: it.evidenceExpiresAt?.slice(0, 10) ?? '',
      dueAt: it.dueAt?.slice(0, 10) ?? '', waiverReason: it.waiverReason, waiverApprover: it.waiverApprover });
  }
  function submitSignoff(e: React.FormEvent) {
    e.preventDefault(); if (!sel || sel.sample) { setMsg('Sign-off needs a real release.'); return; }
    if (!signForm.by.trim()) { setMsg('Sign-off name required.'); return; }
    const so = signoff(sel, signForm.by, signForm.role, signForm.decision, signForm.note);
    updateSel(r => ({ ...r, signoffs: [...r.signoffs, so] }));
    setMsg(`Signed off ${so.decision} by ${so.by} — snapshot frozen at verdict ${so.verdict}, readiness ${so.readiness ?? 'unknown'}%.`);
  }

  return (
    <main>
      <div className="deck" aria-hidden="true">{Array.from({ length: 18 }, (_, i) => <span key={i} />)}</div>
      <header><div className="rocket" aria-hidden="true">🚀</div>
        <div><h1>ReadinessDeck</h1>
        <p>Release go / no-go without wishful thinking — unknown checks and expired evidence never read as ready.</p></div>
      </header>
      {hasSample && <p className="banner">Showing <b>SAMPLE</b> release (labelled, excluded from metrics &amp; exports).
        Import a checklist or create a real release and the sample is purged.</p>}
      {msg && <p className="msg" role="status">{msg}</p>}

      <section className="cards">
        {m ? (Object.keys(VERDICT_ICON) as (keyof typeof VERDICT_ICON)[]).map(v => (
          <div key={v} className="card"><strong>{m.counts[v]}</strong><span>{VERDICT_ICON[v]} releases</span></div>))
          : <div className="card"><strong>—</strong><span>No real releases yet (unknown, not zero)</span></div>}
      </section>

      <section className="panel">
        <h2>Import checklist</h2>
        <p>CSV / JSON / NDJSON rows: release, version, check, critical, status
          (pass/fail/waived/unknown), owner, evidence link, due, waiver reason + approver.
          Nested JSON releases with items[] also work. Bad rows counted, secrets redacted,
          non-http(s) evidence refused, re-import dedupes by check.</p>
        <div className="row">
          <button onClick={() => fileRef.current?.click()}>📥 Import file</button>
          <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.txt" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = ''; }} />
          <button onClick={() => download('readinessdeck-backup.json', exportBackup(state))}>💾 Backup</button>
          <button onClick={() => backupRef.current?.click()}>♻ Restore backup</button>
          <input ref={backupRef} type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
            const restored = importBackup(await f.text());
            if (!restored) { setMsg('That file is not a ReadinessDeck backup.'); return; }
            if (confirm('Replace current releases with this backup?')) { setState(restored); setSelId(null); setMsg('Backup restored.'); }
          }} />
          <button onClick={() => download('freeze-reminders.ics', freezeIcs(state))}>📅 Freeze reminders (.ics)</button>
          {!hasSample && <button onClick={() => { if (confirm('Reload SAMPLE? It replaces the view.')) { setState(sampleState()); setSelId(null); } }}>Reload SAMPLE</button>}
        </div>
      </section>

      <section className="panel">
        <h2>New release (8-check template)</h2>
        <form onSubmit={submitRelease} className="grid">
          <label>Name*<input value={relForm.name} onChange={e => setRelForm({ ...relForm, name: e.target.value })} placeholder="Checkout" /></label>
          <label>Version<input value={relForm.version} onChange={e => setRelForm({ ...relForm, version: e.target.value })} placeholder="v2.4.0" /></label>
          <label>Release owner<input value={relForm.owner} onChange={e => setRelForm({ ...relForm, owner: e.target.value })} /></label>
          <label>Code freeze<input type="date" value={relForm.freezeAt} onChange={e => setRelForm({ ...relForm, freezeAt: e.target.value })} /></label>
          <label>Target ship<input type="date" value={relForm.targetAt} min={localToday()} onChange={e => setRelForm({ ...relForm, targetAt: e.target.value })} /></label>
          <button type="submit">Create release</button>
        </form>
      </section>

      <section className="panel">
        <div className="row"><h2>Releases</h2>
          {state.releases.map(r => (
            <button key={r.id} className={sel?.id === r.id ? 'active-btn' : 'ghost'}
              onClick={() => setSelId(r.id)}>{r.name} {r.version}{r.sample ? ' (SAMPLE)' : ''} · {assess(r, now).verdict}</button>))}
        </div>
        {sel && a && <>
          <div className={`verdict v-${a.verdict.replace(/ /g, '-')}`}>
            <strong>{VERDICT_ICON[a.verdict]}</strong>
            <span>readiness {a.readiness ?? 'unknown'}% ({a.ready}/{a.total} checks ready)
              {sel.freezeAt ? ` · freeze ${sel.freezeAt.slice(0, 10)}` : ''}
              {sel.targetAt ? ` · ship ${sel.targetAt.slice(0, 10)}` : ''} · source {sel.source}</span>
            <div className="bar"><i style={{ width: `${a.readiness ?? 0}%` }} /></div>
          </div>
          {!!a.blockers.length && <><h3>Blockers</h3><ul>{a.blockers.map(b => <li key={b}>⛔ {b}</li>)}</ul></>}
          {!!a.warnings.length && <><h3>Warnings</h3><ul>{a.warnings.map(w => <li key={w}>⚠ {w}</li>)}</ul></>}
          <div className="row">
            <button onClick={() => download(`${sel.name}-${sel.version}-go-nogo.md`.replace(/\s+/g, '-'), goNoGoBrief(sel))}>📋 Go/No-Go brief (.md)</button>
            {!sel.sample && <button onClick={() => { if (confirm(`Delete ${sel.name} ${sel.version}?`)) { setState(s => ({ releases: s.releases.filter(r => r.id !== sel.id) })); setSelId(null); } }}>Delete release</button>}
            <label>Compare with <select value={cmpId} onChange={e => setCmpId(e.target.value)}>
              <option value="">(none)</option>
              {state.releases.filter(r => r.id !== sel.id).map(r =>
                <option key={r.id} value={r.id}>{r.name} {r.version}</option>)}
            </select></label>
          </div>
          {cmp && (() => { const c = compareReleases(cmp, sel, now); return (
            <p className="dim">vs {cmp.name} {cmp.version}: {c.from.verdict} → {c.to.verdict},
              readiness delta {c.readinessDelta ?? 'unknown'} pts.
              {c.changes.length ? ' ' + c.changes.join('; ') : ' No check changes.'}</p>); })()}

          {sel.items.map(it => {
            const st = itemState(it, now);
            return (
              <article key={it.id} className={`item st-${st.state}`}>
                <div className="item-head"><strong>{it.title}</strong>{it.critical && <span className="pill">critical</span>}
                  <span className="pill">{it.status} / {st.state}</span>
                  <span className="dim">owner {it.owner || '(none)'}{it.dueAt ? ` · due ${it.dueAt.slice(0, 10)}` : ''}</span></div>
                <p className="dim">{st.reason}
                  {it.evidenceUrl && <> · <a href={it.evidenceUrl} target="_blank" rel="noreferrer">evidence</a>
                    {it.evidenceExpiresAt ? ` (expires ${it.evidenceExpiresAt.slice(0, 10)})` : ''}</>}</p>
                <div className="row"><button onClick={() => startEdit(it)}>Edit</button>
                  {!sel.sample && <button onClick={() => { if (confirm(`Remove check "${it.title}"?`)) updateSel(r => ({ ...r, items: r.items.filter(x => x.id !== it.id) })); }}>Remove</button>}</div>
              </article>);
          })}
          {!sel.items.length && <p>No checks — readiness unknown, never GO. Add checks below.</p>}

          <h3>{editItem ? 'Edit check' : 'Add check'}</h3>
          <form onSubmit={submitItem} className="grid">
            <label>Title*<input value={itemForm.title} onChange={e => setItemForm({ ...itemForm, title: e.target.value })} /></label>
            <label>Status<select value={itemForm.status} onChange={e => setItemForm({ ...itemForm, status: e.target.value as Status })}>
              <option value="unknown">unknown</option><option value="pass">pass</option>
              <option value="fail">fail</option><option value="waived">waived</option></select></label>
            <label className="check"><input type="checkbox" checked={itemForm.critical}
              onChange={e => setItemForm({ ...itemForm, critical: e.target.checked })} /> Critical</label>
            <label>Owner<input value={itemForm.owner} onChange={e => setItemForm({ ...itemForm, owner: e.target.value })} /></label>
            <label>Evidence URL (http/https)<input value={itemForm.evidenceUrl} onChange={e => setItemForm({ ...itemForm, evidenceUrl: e.target.value })} placeholder="https://ci.example/run/1" /></label>
            <label>Evidence expires<input type="date" value={itemForm.evidenceExpiresAt} onChange={e => setItemForm({ ...itemForm, evidenceExpiresAt: e.target.value })} /></label>
            <label>Due<input type="date" value={itemForm.dueAt} onChange={e => setItemForm({ ...itemForm, dueAt: e.target.value })} /></label>
            <label>Waiver reason<input value={itemForm.waiverReason} onChange={e => setItemForm({ ...itemForm, waiverReason: e.target.value })} /></label>
            <label>Waiver approver<input value={itemForm.waiverApprover} onChange={e => setItemForm({ ...itemForm, waiverApprover: e.target.value })} /></label>
            <button type="submit">{editItem ? 'Save check' : 'Add check'}</button>
            {editItem && <button type="button" onClick={() => setEditItem(null)}>Cancel</button>}
          </form>

          <h3>Sign-off (snapshot)</h3>
          {sel.signoffs.map(s => <p key={s.id}>✍ {s.by} ({s.role || 'role unstated'}): <b>{s.decision}</b> at {s.at.slice(0, 16).replace('T', ' ')}
            — verdict then {s.verdict}, readiness {s.readiness ?? 'unknown'}%{s.note ? ` · ${s.note}` : ''}</p>)}
          {!sel.signoffs.length && <p className="dim">No sign-offs yet.</p>}
          <form onSubmit={submitSignoff} className="grid">
            <label>Name*<input value={signForm.by} onChange={e => setSignForm({ ...signForm, by: e.target.value })} /></label>
            <label>Role<input value={signForm.role} onChange={e => setSignForm({ ...signForm, role: e.target.value })} placeholder="Release manager" /></label>
            <label>Decision<select value={signForm.decision} onChange={e => setSignForm({ ...signForm, decision: e.target.value as 'GO' | 'NO-GO' })}>
              <option value="GO">GO</option><option value="NO-GO">NO-GO</option></select></label>
            <label>Note<input value={signForm.note} onChange={e => setSignForm({ ...signForm, note: e.target.value })} /></label>
            <button type="submit">Sign off</button>
          </form>
        </>}
        {!sel && <p>No releases. Create or import one.</p>}
        <p className="dim">{realReleases(state).length} real release(s) stored locally.</p>
      </section>
      <footer>Local-first · no login · zero AI calls · unknown never reads as ready.</footer>
    </main>
  );
}
