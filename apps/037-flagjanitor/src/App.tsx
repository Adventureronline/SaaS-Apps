import { useEffect, useMemo, useRef, useState } from 'react';
import { addFlag, ageBuckets, assess, checklistProgress, cleanupPlan, exportBackup, importBackup,
  localToday, mergeImport, metrics, nowIso, ownerChase, parseImport, realFlags, sampleState,
  sanitizeState, uid, type Category, type Flag, type FlagKind, type State } from './lib';

const KEY = 'flagjanitor-v1';
function load(): State {
  try { const raw = localStorage.getItem(KEY); return raw ? sanitizeState(JSON.parse(raw)) : sampleState(); }
  catch { return sampleState(); }
}
const download = (name: string, text: string) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};
const CAT_LABEL: Record<Category, string> = {
  'cleanup-ready': '🧹 Cleanup-ready', review: '👀 Review', keep: '✅ Keep',
  unknown: '❓ Unknown', archived: '🗄 Archived',
};

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState<'all' | Category>('all');
  const [query, setQuery] = useState('');
  const [fullSnapshot, setFullSnapshot] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState({ key: '', name: '', kind: 'temporary' as FlagKind,
    createdAt: localToday(), lastEvaluatedAt: '', expiryAt: '', owner: '', tags: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { setMsg('⚠ Storage full — export a backup now.'); }
  }, [state]);

  const now = useMemo(() => new Date(), [state]);
  const m = metrics(state, now);
  const buckets = ageBuckets(state, now);
  const chase = ownerChase(state, now);
  const hasSample = state.flags.some(f => f.sample);
  const visible = state.flags
    .filter(f => filter === 'all' || assess(f, now).category === filter)
    .filter(f => !query || `${f.key} ${f.name} ${f.owner} ${f.tags.join(' ')}`.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => (assess(b, now).score ?? -1) - (assess(a, now).score ?? -1));

  async function onImport(file: File) {
    const text = await file.text();
    const r = parseImport(text, `import:${file.name}`);
    if (!r.flags.length) { setMsg(`Nothing imported. Skipped ${r.skipped}. ${r.reasons.slice(0, 3).join('; ')}`); return; }
    const { state: next, diff } = mergeImport(state, r.flags, fullSnapshot);
    setState(next);
    setMsg(`Imported ${r.flags.length} flags (skipped ${r.skipped}, duplicates ${r.duplicates}, secrets redacted/refused ${r.redacted}). `
      + `Diff: +${diff.added.length} new, ${diff.changed.length} changed, ${diff.removed.length} removed${fullSnapshot ? ' (dropped)' : ' (kept — partial import)'}, ${diff.unchanged} unchanged.`
      + (r.reasons.length ? ` ${r.reasons.slice(0, 3).join('; ')}` : ''));
  }
  function submitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.key.trim()) { setMsg('Flag key is required.'); return; }
    const dup = realFlags(state).some(f => f.key.toLowerCase() === form.key.trim().toLowerCase() && f.id !== editId);
    if (dup) { setMsg(`Key "${form.key}" already exists — edit that flag instead.`); return; }
    const base: Flag = {
      id: editId ?? uid(), key: form.key.trim(), name: form.name.trim() || form.key.trim(), kind: form.kind,
      createdAt: form.createdAt ? new Date(form.createdAt).toISOString() : null,
      lastEvaluatedAt: form.lastEvaluatedAt ? new Date(form.lastEvaluatedAt).toISOString() : null,
      lastModifiedAt: nowIso(), expiryAt: form.expiryAt ? new Date(form.expiryAt).toISOString() : null,
      owner: form.owner.trim(), tags: form.tags.split(',').map(t => t.trim()).filter(Boolean),
      archived: false, description: '', source: 'manual', checkedAt: nowIso(),
      checklist: { removeCode: false, removeConfig: false, verify: false },
    };
    if (editId) {
      setState(s => ({ flags: s.flags.map(f => f.id === editId
        ? { ...base, archived: f.archived, checklist: f.checklist, source: f.source } : f) }));
      setMsg(`Updated ${base.key}.`);
    } else { setState(s => addFlag(s, base)); setMsg(`Added ${base.key}${hasSample ? ' — SAMPLE data purged' : ''}.`); }
    setEditId(null);
    setForm({ key: '', name: '', kind: 'temporary', createdAt: localToday(), lastEvaluatedAt: '', expiryAt: '', owner: '', tags: '' });
  }
  function startEdit(f: Flag) {
    if (f.sample) { setMsg('SAMPLE flags are read-only — import or add a real flag to replace them.'); return; }
    setEditId(f.id);
    setForm({ key: f.key, name: f.name, kind: f.kind,
      createdAt: f.createdAt?.slice(0, 10) ?? '', lastEvaluatedAt: f.lastEvaluatedAt?.slice(0, 10) ?? '',
      expiryAt: f.expiryAt?.slice(0, 10) ?? '', owner: f.owner, tags: f.tags.join(', ') });
  }
  const toggleCheck = (f: Flag, k: keyof Flag['checklist']) =>
    setState(s => ({ flags: s.flags.map(x => x.id === f.id
      ? { ...x, checklist: { ...x.checklist, [k]: !x.checklist[k] } } : x) }));

  return (
    <main>
      <div className="bunting" aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <span key={i} />)}</div>
      <header>
        <div className="broom" aria-hidden="true">🧹</div>
        <div>
          <h1>FlagJanitor</h1>
          <p>Sweep out stale feature flags — safely. Permanent flags are never stale, unknown data is never “safe to delete”.</p>
        </div>
      </header>
      {hasSample && <p className="banner">Showing <b>SAMPLE</b> flags (labelled, excluded from metrics &amp; exports).
        Import a LaunchDarkly / Flagsmith / Unleash export or add a real flag and the sample is purged.</p>}
      {msg && <p className="msg" role="status">{msg}</p>}

      <section className="cards">
        {m ? (Object.keys(CAT_LABEL) as Category[]).map(c => (
          <button key={c} className={`card cat-${c} ${filter === c ? 'active' : ''}`}
            onClick={() => setFilter(filter === c ? 'all' : c)}>
            <strong>{m.counts[c]}</strong><span>{CAT_LABEL[c]}</span>
          </button>)) : <div className="card"><strong>—</strong><span>No real flags yet (unknown, not zero)</span></div>}
      </section>

      <section className="panel">
        <h2>Import flags</h2>
        <p>CSV / JSON / NDJSON with LaunchDarkly, Flagsmith or Unleash-ish fields
          (key, kind/type, created, last evaluated/seen, owner/maintainer, tags, archived).
          Bad rows are counted, secret keys are redacted/refused, re-import shows a diff.</p>
        <label className="check"><input type="checkbox" checked={fullSnapshot}
          onChange={e => setFullSnapshot(e.target.checked)} /> Full snapshot — flags missing from this import are removed</label>
        <div className="row">
          <button onClick={() => fileRef.current?.click()}>📥 Import file</button>
          <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.txt" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = ''; }} />
          <button onClick={() => download('flagjanitor-cleanup-plan.md', cleanupPlan(state))}>📋 Cleanup plan (.md)</button>
          <button onClick={() => download('flagjanitor-backup.json', exportBackup(state))}>💾 Backup</button>
          <button onClick={() => backupRef.current?.click()}>♻ Restore backup</button>
          <input ref={backupRef} type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
            const restored = importBackup(await f.text());
            if (!restored) { setMsg('That file is not a FlagJanitor backup.'); return; }
            if (confirm('Replace current flags with this backup?')) { setState(restored); setMsg('Backup restored.'); }
          }} />
          {hasSample ? null : <button onClick={() => { if (confirm('Reload SAMPLE flags? Real flags are kept out — sample replaces the view.')) setState(sampleState()); }}>Reload SAMPLE</button>}
        </div>
      </section>

      <section className="panel">
        <h2>{editId ? 'Edit flag' : 'Add flag manually'}</h2>
        <form onSubmit={submitForm} className="grid">
          <label>Key*<input value={form.key} onChange={e => setForm({ ...form, key: e.target.value })} placeholder="new-checkout" /></label>
          <label>Name<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
          <label>Kind<select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as FlagKind })}>
            <option value="temporary">temporary</option><option value="permanent">permanent</option>
            <option value="unknown">unknown</option></select></label>
          <label>Created<input type="date" value={form.createdAt} onChange={e => setForm({ ...form, createdAt: e.target.value })} /></label>
          <label>Last evaluated<input type="date" value={form.lastEvaluatedAt} onChange={e => setForm({ ...form, lastEvaluatedAt: e.target.value })} /></label>
          <label>Expiry<input type="date" value={form.expiryAt} onChange={e => setForm({ ...form, expiryAt: e.target.value })} /></label>
          <label>Owner<input value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} placeholder="(blank = ownerless)" /></label>
          <label>Tags (comma)<input value={form.tags} onChange={e => setForm({ ...form, tags: e.target.value })} /></label>
          <button type="submit">{editId ? 'Save changes' : 'Add flag'}</button>
          {editId && <button type="button" onClick={() => setEditId(null)}>Cancel edit</button>}
        </form>
      </section>

      <section className="panel">
        <h2>Age buckets</h2>
        <div className="buckets">{Object.entries(buckets).map(([k, v]) => (
          <div key={k}><span>{k}</span><div className="bar"><i style={{ width: `${Math.min(100, v * 18)}%` }} /></div><b>{v}</b></div>))}
        </div>
        <h2>Owner chase list</h2>
        {chase.length ? chase.map(g => (
          <p key={g.owner}><b>{g.owner}</b>: {g.flags.map(f => f.key).join(', ')}</p>
        )) : <p>Nothing to chase — no cleanup-ready or review flags in real data.</p>}
      </section>

      <section className="panel">
        <div className="row"><h2>Flags ({visible.length})</h2>
          <input className="search" placeholder="Search key, owner, tag…" value={query} onChange={e => setQuery(e.target.value)} /></div>
        {visible.map(f => {
          const a = assess(f, now);
          return (
            <article key={f.id} className={`flag cat-${a.category}`}>
              <div className="flag-head">
                <strong>{f.key}</strong>{f.sample && <span className="sample">SAMPLE</span>}
                <span className="pill">{CAT_LABEL[a.category]}</span>
                <span className="score">{a.score == null ? 'score unknown' : `stale score ${a.score}`}</span>
                <span className="dim">{f.kind} · age {a.ageDays ?? 'unknown'}d · idle {a.idleDays ?? 'unknown'}d · owner {f.owner || '(ownerless)'}</span>
              </div>
              {f.name !== f.key && <p className="dim">{f.name}{f.tags.length ? ` · ${f.tags.join(', ')}` : ''}</p>}
              <ul>{a.deductions.map(d => <li key={d.label}>+{d.points} {d.label}</li>)}
                {a.reasons.map(r => <li key={r}>{r}</li>)}</ul>
              <p className="dim">Source {f.source} · checked {f.checkedAt.slice(0, 10)} · checklist {checklistProgress(f)}/3</p>
              <div className="row">
                {(['removeCode', 'removeConfig', 'verify'] as const).map(k => (
                  <label key={k} className="check"><input type="checkbox" checked={f.checklist[k]}
                    disabled={!!f.sample} onChange={() => toggleCheck(f, k)} />
                    {k === 'removeCode' ? 'Remove code' : k === 'removeConfig' ? 'Remove config' : 'Verify'}</label>))}
                <button onClick={() => startEdit(f)}>Edit</button>
                {!f.sample && <button onClick={() => { if (confirm(`Delete ${f.key}?`)) setState(s => ({ flags: s.flags.filter(x => x.id !== f.id) })); }}>Delete</button>}
              </div>
            </article>);
        })}
        {!visible.length && <p>No flags match this filter.</p>}
      </section>
      <footer>Local-first · no login · zero AI calls · unknown never reads as safe-to-delete.</footer>
    </main>
  );
}
