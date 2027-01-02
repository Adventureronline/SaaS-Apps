import { useEffect, useMemo, useRef, useState } from 'react';
import { addService, assess, blastRadius, chaseExport, exportBackup, importBackup,
  localToday, mergeImport, metrics, nowIso, ownerChase, parseImport, realServices, safeLink,
  sampleState, sanitizeState, singlePointOfKnowledge, staleReviews, uid,
  type Category, type Lifecycle, type OwnerStatus, type Service, type State, type Tier } from './lib';

const KEY = 'owneratlas-v1';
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
  orphan: '🧭 Orphan', 'at-risk': '⚠ At-risk', covered: '✅ Covered',
  unknown: '❓ Unknown', deprecated: '🗄 Deprecated',
};
const emptyForm = () => ({ name: '', ownerTeam: '', ownerPerson: '', ownerStatus: 'unknown' as OwnerStatus,
  oncall: '', tier: 'unknown' as Tier, lifecycle: 'active' as Lifecycle,
  repo: '', runbook: '', dashboard: '', dependencies: '', lastReviewedAt: localToday() });

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState<'all' | Category>('all');
  const [query, setQuery] = useState('');
  const [fullSnapshot, setFullSnapshot] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [blastName, setBlastName] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { setMsg('⚠ Storage full — export a backup now.'); }
  }, [state]);

  const now = useMemo(() => new Date(), [state]);
  const m = metrics(state, now);
  const chase = ownerChase(state, now);
  const spok = singlePointOfKnowledge(state);
  const stale = staleReviews(state, now);
  const hasSample = state.services.some(x => x.sample);
  const blast = blastName ? blastRadius(state, blastName) : null;
  const visible = state.services
    .filter(x => filter === 'all' || assess(x, now).category === filter)
    .filter(x => !query || `${x.name} ${x.ownerTeam} ${x.ownerPerson} ${x.oncall} ${x.tags.join(' ')}`
      .toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => (assess(a, now).score ?? 999) - (assess(b, now).score ?? 999));

  async function onImport(file: File) {
    const text = await file.text();
    const r = parseImport(text, `import:${file.name}`);
    if (!r.services.length) { setMsg(`Nothing imported. Skipped ${r.skipped}. ${r.reasons.slice(0, 3).join('; ')}`); return; }
    const preview = `Import ${r.services.length} services from ${file.name}? `
      + `Skipped ${r.skipped}, duplicates ${r.duplicates}, secrets/links dropped ${r.redacted}.`
      + (r.reasons.length ? `\n${r.reasons.slice(0, 5).join('\n')}` : '');
    if (!confirm(preview)) { setMsg('Import cancelled — nothing changed.'); return; }
    const { state: next, diff } = mergeImport(state, r.services, fullSnapshot);
    setState(next);
    setMsg(`Imported ${r.services.length} services (skipped ${r.skipped}, duplicates ${r.duplicates}, dropped ${r.redacted}). `
      + `Diff: +${diff.added.length} new, ${diff.changed.length} changed, ${diff.removed.length} removed${fullSnapshot ? ' (dropped)' : ' (kept — partial import)'}, ${diff.unchanged} unchanged.`);
  }
  function submitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) { setMsg('Service name is required.'); return; }
    const dup = realServices(state).some(x => x.name.toLowerCase() === form.name.trim().toLowerCase() && x.id !== editId);
    if (dup) { setMsg(`Service "${form.name}" already exists — edit that one instead.`); return; }
    const base: Service = {
      id: editId ?? uid(), name: form.name.trim(),
      ownerTeam: form.ownerTeam.trim(), ownerPerson: form.ownerPerson.trim(), ownerStatus: form.ownerStatus,
      oncall: form.oncall.trim(), tier: form.tier, lifecycle: form.lifecycle,
      repo: safeLink(form.repo), runbook: safeLink(form.runbook), dashboard: safeLink(form.dashboard),
      dependencies: form.dependencies.split(',').map(x => x.trim()).filter(Boolean),
      description: '', tags: [],
      lastReviewedAt: form.lastReviewedAt ? new Date(form.lastReviewedAt).toISOString() : null,
      source: 'manual', checkedAt: nowIso(),
    };
    if ((form.repo && !base.repo) || (form.runbook && !base.runbook) || (form.dashboard && !base.dashboard))
      setMsg('Note: a link was dropped — only safe http/https URLs are kept.');
    if (editId) {
      setState(s => ({ services: s.services.map(x => x.id === editId
        ? { ...base, description: x.description, tags: x.tags, source: x.source } : x) }));
      setMsg(`Updated ${base.name}.`);
    } else { setState(s => addService(s, base)); setMsg(`Added ${base.name}${hasSample ? ' — SAMPLE data purged' : ''}.`); }
    setEditId(null); setForm(emptyForm());
  }
  function startEdit(x: Service) {
    if (x.sample) { setMsg('SAMPLE services are read-only — import or add a real service to replace them.'); return; }
    setEditId(x.id);
    setForm({ name: x.name, ownerTeam: x.ownerTeam, ownerPerson: x.ownerPerson, ownerStatus: x.ownerStatus,
      oncall: x.oncall, tier: x.tier, lifecycle: x.lifecycle, repo: x.repo, runbook: x.runbook,
      dashboard: x.dashboard, dependencies: x.dependencies.join(', '),
      lastReviewedAt: x.lastReviewedAt?.slice(0, 10) ?? '' });
  }

  return (
    <main>
      <div className="mapgrid" aria-hidden="true"><span className="compass">🧭</span></div>
      <header>
        <div className="pin" aria-hidden="true">📍</div>
        <div>
          <h1>OwnerAtlas</h1>
          <p>Map who owns every service — orphans, stale ownership, single points of knowledge.
            Unknown tier is never assumed low; a departed owner is not ownership.</p>
        </div>
      </header>
      {hasSample && <p className="banner">Showing <b>SAMPLE</b> services (labelled, excluded from metrics &amp; exports).
        Import a Backstage catalog / CSV / JSON export or add a real service and the sample is purged.</p>}
      {msg && <p className="msg" role="status">{msg}</p>}

      <section className="cards">
        {m ? <>
          <div className="card coverage"><strong>{m.coverage == null ? 'unknown' : `${m.coverage}%`}</strong>
            <span>Ownership coverage ({m.counts.covered}/{m.eligible} eligible, deprecated excluded)</span></div>
          {(Object.keys(CAT_LABEL) as Category[]).map(c => (
            <button key={c} className={`card cat-${c} ${filter === c ? 'active' : ''}`}
              onClick={() => setFilter(filter === c ? 'all' : c)}>
              <strong>{m.counts[c]}</strong><span>{CAT_LABEL[c]}</span>
            </button>))}
        </> : <div className="card"><strong>—</strong><span>No real services yet (coverage unknown, not zero)</span></div>}
      </section>
      {m && m.topDeductions.length > 0 && (
        <section className="panel"><h2>Top coverage deductions</h2>
          <ul>{m.topDeductions.slice(0, 6).map(d => <li key={d.label}>{d.count}× {d.label}</li>)}</ul>
        </section>)}

      <section className="panel">
        <h2>Import catalog</h2>
        <p>CSV / JSON / NDJSON, including Backstage <code>catalog-info</code> entities as JSON
          (metadata.name, spec.owner group:/user:, spec.lifecycle, spec.dependsOn, links, annotations).
          Bad rows counted with reasons, unsafe links and secrets dropped, re-import shows a diff.</p>
        <label className="check"><input type="checkbox" checked={fullSnapshot}
          onChange={e => setFullSnapshot(e.target.checked)} /> Full snapshot — services missing from this import are removed</label>
        <div className="row">
          <button onClick={() => fileRef.current?.click()}>📥 Import file</button>
          <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.txt" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = ''; }} />
          <button onClick={() => download('owneratlas-chase-list.md', chaseExport(state))}>📋 Chase list (.md)</button>
          <button onClick={() => download('owneratlas-backup.json', exportBackup(state))}>💾 Backup</button>
          <button onClick={() => backupRef.current?.click()}>♻ Restore backup</button>
          <input ref={backupRef} type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
            const restored = importBackup(await f.text());
            if (!restored) { setMsg('That file is not an OwnerAtlas backup.'); return; }
            if (confirm('Replace current services with this backup?')) { setState(restored); setMsg('Backup restored.'); }
          }} />
          {!hasSample && <button onClick={() => { if (confirm('Reload SAMPLE services? This replaces the current view.')) setState(sampleState()); }}>Reload SAMPLE</button>}
        </div>
      </section>

      <section className="panel">
        <h2>{editId ? 'Edit service' : 'Add service manually'}</h2>
        <form onSubmit={submitForm} className="grid">
          <label>Name*<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="payments-api" /></label>
          <label>Owner team<input value={form.ownerTeam} onChange={e => setForm({ ...form, ownerTeam: e.target.value })} /></label>
          <label>Owner person<input value={form.ownerPerson} onChange={e => setForm({ ...form, ownerPerson: e.target.value })} /></label>
          <label>Owner status<select value={form.ownerStatus} onChange={e => setForm({ ...form, ownerStatus: e.target.value as OwnerStatus })}>
            <option value="unknown">unknown</option><option value="active">active</option><option value="left">left company</option></select></label>
          <label>On-call<input value={form.oncall} onChange={e => setForm({ ...form, oncall: e.target.value })} placeholder="payments-oncall" /></label>
          <label>Tier<select value={form.tier} onChange={e => setForm({ ...form, tier: e.target.value as Tier })}>
            <option value="unknown">unknown</option><option value="critical">critical</option>
            <option value="high">high</option><option value="medium">medium</option><option value="low">low</option></select></label>
          <label>Lifecycle<select value={form.lifecycle} onChange={e => setForm({ ...form, lifecycle: e.target.value as Lifecycle })}>
            <option value="active">active</option><option value="experimental">experimental</option>
            <option value="deprecated">deprecated</option><option value="unknown">unknown</option></select></label>
          <label>Repo URL<input value={form.repo} onChange={e => setForm({ ...form, repo: e.target.value })} placeholder="https://…" /></label>
          <label>Runbook URL<input value={form.runbook} onChange={e => setForm({ ...form, runbook: e.target.value })} placeholder="https://…" /></label>
          <label>Dashboard URL<input value={form.dashboard} onChange={e => setForm({ ...form, dashboard: e.target.value })} placeholder="https://…" /></label>
          <label>Dependencies (comma)<input value={form.dependencies} onChange={e => setForm({ ...form, dependencies: e.target.value })} /></label>
          <label>Ownership reviewed<input type="date" value={form.lastReviewedAt} onChange={e => setForm({ ...form, lastReviewedAt: e.target.value })} /></label>
          <button type="submit">{editId ? 'Save changes' : 'Add service'}</button>
          {editId && <button type="button" onClick={() => { setEditId(null); setForm(emptyForm()); }}>Cancel edit</button>}
        </form>
      </section>

      <section className="panel">
        <h2>Single point of knowledge</h2>
        {spok.length ? spok.map(g => (
          <p key={g.person}>⚠ <b>{g.person}</b> owns {g.services.length} critical/high services: {g.services.map(x => x.name).join(', ')}</p>
        )) : <p>No person owns 3+ critical/high services in real data.</p>}
        <h2>Stale ownership reviews (&gt;180d or unknown)</h2>
        {stale.length ? <ul>{stale.slice(0, 12).map(({ service, age }) => (
          <li key={service.id}>{service.name} — {age == null ? 'review date unknown' : `${age}d since review`}</li>))}</ul>
          : <p>All eligible services reviewed within 180 days.</p>}
        <h2>Owner chase list</h2>
        {chase.length ? chase.map(g => (
          <p key={g.owner}><b>{g.owner}</b>: {g.services.map(x => x.name).join(', ')}</p>
        )) : <p>Nothing to chase — no orphan / at-risk / unknown services in real data.</p>}
      </section>

      <section className="panel">
        <h2>Dependency blast list</h2>
        <div className="row">
          <input className="search" placeholder="Service name — who depends on it?" value={blastName}
            onChange={e => setBlastName(e.target.value)} />
        </div>
        {blast && (blast.transitive.length
          ? <p><b>{blast.direct.length}</b> direct, <b>{blast.transitive.length}</b> total dependents of
              “{blastName}”: {blast.transitive.map(x => x.name).join(', ')}</p>
          : <p>No real service depends on “{blastName}” (or it is not in the catalog).</p>)}
        {blast && blast.unresolved.length > 0 &&
          <p className="dim">Unresolved dependency names in catalog: {blast.unresolved.join(', ')}</p>}
      </section>

      <section className="panel">
        <div className="row"><h2>Services ({visible.length})</h2>
          <input className="search" placeholder="Search name, owner, on-call, tag…" value={query}
            onChange={e => setQuery(e.target.value)} /></div>
        {visible.map(x => {
          const a = assess(x, now);
          return (
            <article key={x.id} className={`svc cat-${a.category}`}>
              <div className="svc-head">
                <strong>📍 {x.name}</strong>{x.sample && <span className="sample">SAMPLE</span>}
                <span className="pill">{CAT_LABEL[a.category]}</span>
                <span className="score">{a.score == null ? 'score unknown' : `coverage score ${a.score}`}</span>
                <span className="dim">{x.tier} · {x.lifecycle} · owner {a.effectiveOwner || '(none)'}
                  {x.ownerStatus === 'left' ? ' (named owner left)' : ''} · on-call {x.oncall || '(none)'}
                  · review {a.reviewAgeDays == null ? 'unknown' : `${a.reviewAgeDays}d ago`}</span>
              </div>
              {(x.description || x.dependencies.length > 0) &&
                <p className="dim">{x.description}{x.dependencies.length ? ` · depends on: ${x.dependencies.join(', ')}` : ''}</p>}
              <ul>{a.deductions.map(d => <li key={d.label}>−{d.points} {d.label}</li>)}
                {a.reasons.map(r => <li key={r}>{r}</li>)}</ul>
              <p className="dim">Source {x.source} · checked {x.checkedAt.slice(0, 10)}
                {[['repo', x.repo], ['runbook', x.runbook], ['dashboard', x.dashboard]]
                  .filter(([, u]) => u).map(([k, u]) => (
                    <span key={k}> · <a href={u} target="_blank" rel="noreferrer">{k}</a></span>))}</p>
              <div className="row">
                <button onClick={() => setBlastName(x.name)}>Blast list</button>
                <button onClick={() => startEdit(x)}>Edit</button>
                {!x.sample && <button onClick={() => { if (confirm(`Delete ${x.name}?`)) setState(s => ({ services: s.services.filter(y => y.id !== x.id) })); }}>Delete</button>}
              </div>
            </article>);
        })}
        {!visible.length && <p>No services match this filter.</p>}
      </section>
      <footer>Local-first · no login · zero AI calls · unknown never reads as covered.</footer>
    </main>
  );
}
