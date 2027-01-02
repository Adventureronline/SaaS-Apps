import { useEffect, useMemo, useRef, useState } from 'react';
import { addGrant, assess, auditCsv, auditMarkdown, checklistProgress, expiryIcs, exportBackup,
  extendGrant, importBackup, localToday, looksSecret, mergeImport, metrics, nowIso, parseImport,
  people, personKey, realGrants, revokeGrant, sampleState, sanitizeState, sponsorChase, uid,
  type AccessLevel, type Category, type Grant, type GrantStatus, type ImportResult,
  type State } from './lib';

const KEY = 'contractorwatch-v1';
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
  critical: '🚨 Expired but active', expiring: '⏳ Expiring ≤30d', attention: '⚠ Attention',
  ok: '✅ OK', pending: '🕐 Pending', closed: '🔒 Closed',
};
const SEV_ICON = { critical: '🚨', high: '🔴', medium: '🟠', info: '🔵' } as const;
const emptyForm = () => ({ person: '', company: '', sponsor: '', systems: '',
  accessLevel: 'unknown' as AccessLevel, startAt: localToday(), endAt: '', endState: 'dated',
  lastUsedAt: '', status: 'active' as GrantStatus });

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState<'all' | Category>('all');
  const [query, setQuery] = useState('');
  const [fullSnapshot, setFullSnapshot] = useState(false);
  const [preview, setPreview] = useState<{ result: ImportResult; name: string } | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [extendId, setExtendId] = useState<string | null>(null);
  const [extForm, setExtForm] = useState({ newEndAt: '', approvedBy: '', reason: '' });
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { setMsg('⚠ Storage full — export a backup now.'); }
  }, [state]);

  const now = useMemo(() => new Date(), [state]);
  const m = metrics(state, now);
  const chase = sponsorChase(state, now);
  const folks = people(state, now);
  const hasSample = state.grants.some(g => g.sample);
  const visible = state.grants
    .filter(g => filter === 'all' || assess(g, now).category === filter)
    .filter(g => !query || `${g.person} ${g.company} ${g.sponsor} ${g.systems.join(' ')}`
      .toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => (assess(a, now).daysToExpiry ?? 9999) - (assess(b, now).daysToExpiry ?? 9999));

  async function onImportFile(file: File) {
    const r = parseImport(await file.text(), `import:${file.name}`);
    if (!r.grants.length) {
      setMsg(`Nothing to import. Skipped ${r.skipped}. ${r.reasons.slice(0, 3).join('; ')}`); return;
    }
    setPreview({ result: r, name: file.name });
    const { diff } = mergeImport(state, r.grants, fullSnapshot);
    setMsg(`Preview ${file.name}: ${r.grants.length} grants (skipped ${r.skipped}, duplicates ${r.duplicates}, `
      + `secrets redacted/refused ${r.redacted}). Diff: +${diff.added.length} new, ${diff.changed.length} changed, `
      + `${diff.removed.length} removed${fullSnapshot ? ' (will drop)' : ' (kept — partial import)'}, ${diff.unchanged} unchanged.`
      + (r.reasons.length ? ` ${r.reasons.slice(0, 3).join('; ')}` : ''));
  }
  function applyPreview() {
    if (!preview) return;
    setState(mergeImport(state, preview.result.grants, fullSnapshot).state);
    setMsg(`Imported ${preview.result.grants.length} grants from ${preview.name}${hasSample ? ' — SAMPLE data purged' : ''}.`);
    setPreview(null);
  }
  function submitForm(e: React.FormEvent) {
    e.preventDefault();
    if (!form.person.trim()) { setMsg('Person is required.'); return; }
    if ([form.person, form.company, form.sponsor, form.systems].some(v => looksSecret(v))) {
      setMsg('Secret-shaped values are refused — never paste tokens or passwords here.'); return;
    }
    const endState = form.endState as Grant['endState'];
    if (endState === 'dated' && !form.endAt) {
      setMsg('Pick an end date, or explicitly choose “no expiry” / “unknown” — blank is never silently safe.'); return;
    }
    const base: Grant = {
      id: editId ?? uid(), person: form.person.trim(), company: form.company.trim(),
      sponsor: form.sponsor.trim(),
      systems: form.systems.split(',').map(t => t.trim()).filter(Boolean),
      accessLevel: form.accessLevel,
      startAt: form.startAt ? new Date(form.startAt).toISOString() : null,
      endAt: endState === 'dated' && form.endAt ? new Date(form.endAt).toISOString() : null,
      endState,
      lastUsedAt: form.lastUsedAt ? new Date(form.lastUsedAt).toISOString() : null,
      status: form.status, closedAt: null, extensions: [], source: 'manual', checkedAt: nowIso(),
    };
    if (editId) {
      setState(s => ({ ...s, grants: s.grants.map(g => g.id === editId
        ? { ...base, extensions: g.extensions, closedAt: g.closedAt, source: g.source } : g) }));
      setMsg(`Updated ${base.person}.`);
    } else {
      setState(s => addGrant(s, base));
      setMsg(`Added ${base.person}${hasSample ? ' — SAMPLE data purged' : ''}.`);
    }
    setEditId(null); setForm(emptyForm());
  }
  function startEdit(g: Grant) {
    if (g.sample) { setMsg('SAMPLE grants are read-only — import or add a real grant to replace them.'); return; }
    setEditId(g.id);
    setForm({ person: g.person, company: g.company, sponsor: g.sponsor, systems: g.systems.join(', '),
      accessLevel: g.accessLevel, startAt: g.startAt?.slice(0, 10) ?? '',
      endAt: g.endAt?.slice(0, 10) ?? '', endState: g.endState,
      lastUsedAt: g.lastUsedAt?.slice(0, 10) ?? '', status: g.status });
  }
  function submitExtend(g: Grant) {
    const { state: next, error } = extendGrant(state, g.id, extForm);
    if (error) { setMsg(error); return; }
    setState(next); setExtendId(null); setExtForm({ newEndAt: '', approvedBy: '', reason: '' });
    setMsg(`Extended ${g.person} to ${extForm.newEndAt} — re-approval by ${extForm.approvedBy} recorded.`);
  }
  const toggleCheck = (person: string, k: keyof State['checklists'][string]) =>
    setState(s => {
      const key = personKey(person);
      const cur = s.checklists[key] ?? { disableAccount: false, revokeTokens: false, removeGroups: false, verify: false };
      return { ...s, checklists: { ...s.checklists, [key]: { ...cur, [k]: !cur[k] } } };
    });

  return (
    <main>
      <header>
        <div className="badge" aria-hidden="true"><span>🪪</span><i className="scan" /></div>
        <div>
          <h1>ContractorWatch</h1>
          <p>Every contractor badge has an expiry. Expired-but-still-active is critical,
            unknown end dates are never safe, revoked access never alerts.</p>
        </div>
      </header>
      {hasSample && <p className="banner">Showing <b>SAMPLE</b> grants (labelled, excluded from metrics &amp; exports).
        Import an IdP/HR export or add a real grant and the sample is purged.</p>}
      {msg && <p className="msg" role="status">{msg}</p>}

      <section className="cards">
        {m ? (Object.keys(CAT_LABEL) as Category[]).map(c => (
          <button key={c} className={`card cat-${c} ${filter === c ? 'active' : ''}`}
            onClick={() => setFilter(filter === c ? 'all' : c)}>
            <strong>{m.counts[c]}</strong><span>{CAT_LABEL[c]}</span>
          </button>)) : <div className="card"><strong>—</strong><span>No real grants yet (unknown, not zero)</span></div>}
      </section>
      {m && <p className="dim">{m.total} real grants · {m.people} people</p>}

      <section className="panel">
        <h2>Import access grants</h2>
        <p>CSV / JSON / NDJSON with IdP/HR-ish fields (person/contractor, company/vendor, sponsor/manager,
          systems/application, access level/role, start/end dates, last login/used, status/enabled).
          A blank end-date column means <b>no expiry</b>; a missing column means <b>unknown</b> — never safe.
          Bad rows are counted, secrets redacted/refused, and you preview the diff before applying.</p>
        <label className="check"><input type="checkbox" checked={fullSnapshot}
          onChange={e => setFullSnapshot(e.target.checked)} /> Full snapshot — grants missing from this import are removed</label>
        <div className="row">
          <button onClick={() => fileRef.current?.click()}>📥 Import file</button>
          <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.txt" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) onImportFile(f); e.target.value = ''; }} />
          {preview && <>
            <button onClick={applyPreview}>✅ Apply import ({preview.result.grants.length})</button>
            <button onClick={() => { setPreview(null); setMsg('Import cancelled — nothing changed.'); }}>Cancel</button>
          </>}
          <button onClick={() => download('contractorwatch-audit.md', auditMarkdown(state))}>📋 Audit list (.md)</button>
          <button onClick={() => download('contractorwatch-audit.csv', auditCsv(state))}>🧾 Audit list (.csv)</button>
          <button onClick={() => {
            const { ics, events, excluded } = expiryIcs(state);
            download('contractorwatch-expiry.ics', ics);
            setMsg(`Calendar: ${events} expiry reminders (7-day alarm); ${excluded} grants excluded (closed, no/unknown end, or already expired).`);
          }}>📅 Expiry reminders (.ics)</button>
          <button onClick={() => download('contractorwatch-backup.json', exportBackup(state))}>💾 Backup</button>
          <button onClick={() => backupRef.current?.click()}>♻ Restore backup</button>
          <input ref={backupRef} type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
            const restored = importBackup(await f.text());
            if (!restored) { setMsg('That file is not a ContractorWatch backup.'); return; }
            if (confirm('Replace current grants with this backup?')) { setState(restored); setMsg('Backup restored.'); }
          }} />
          {!hasSample && realGrants(state).length > 0 &&
            <button onClick={() => { if (confirm('Reload SAMPLE grants? This replaces the current view.')) setState(sampleState()); }}>Reload SAMPLE</button>}
        </div>
      </section>

      <section className="panel">
        <h2>{editId ? 'Edit grant' : 'Add grant manually'}</h2>
        <form onSubmit={submitForm} className="grid">
          <label>Person*<input value={form.person} onChange={e => setForm({ ...form, person: e.target.value })} placeholder="Alex Contractor" /></label>
          <label>Company<input value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} /></label>
          <label>Sponsor<input value={form.sponsor} onChange={e => setForm({ ...form, sponsor: e.target.value })} placeholder="(blank = sponsorless)" /></label>
          <label>Systems (comma)<input value={form.systems} onChange={e => setForm({ ...form, systems: e.target.value })} placeholder="VPN, GitHub" /></label>
          <label>Access level<select value={form.accessLevel} onChange={e => setForm({ ...form, accessLevel: e.target.value as AccessLevel })}>
            <option value="unknown">unknown</option><option value="read">read</option>
            <option value="write">write</option><option value="admin">admin</option></select></label>
          <label>Status<select value={form.status} onChange={e => setForm({ ...form, status: e.target.value as GrantStatus })}>
            <option value="active">active</option><option value="pending">pending</option>
            <option value="revoked">revoked</option><option value="expired">expired (deprovisioned)</option>
            <option value="unknown">unknown</option></select></label>
          <label>Start<input type="date" value={form.startAt} onChange={e => setForm({ ...form, startAt: e.target.value })} /></label>
          <label>End<select value={form.endState} onChange={e => setForm({ ...form, endState: e.target.value })}>
            <option value="dated">has end date</option><option value="none">no expiry (flagged)</option>
            <option value="unknown">unknown (never safe)</option></select></label>
          {form.endState === 'dated' &&
            <label>End date<input type="date" value={form.endAt} onChange={e => setForm({ ...form, endAt: e.target.value })} /></label>}
          <label>Last used<input type="date" value={form.lastUsedAt} onChange={e => setForm({ ...form, lastUsedAt: e.target.value })} /></label>
          <button type="submit">{editId ? 'Save changes' : 'Add grant'}</button>
          {editId && <button type="button" onClick={() => { setEditId(null); setForm(emptyForm()); }}>Cancel edit</button>}
        </form>
      </section>

      <section className="panel">
        <h2>Sponsor chase list</h2>
        {chase.length ? chase.map(g => (
          <p key={g.sponsor}><b>{g.sponsor}</b>: {g.grants.map(x => x.person).join(', ')}</p>
        )) : <p>Nothing to chase — no critical, expiring or attention grants in real data.</p>}
        <h2>Deprovision checklist (per person)</h2>
        {folks.filter(p => !p.grants.every(g => g.sample)).length
          ? folks.filter(p => !p.grants.every(g => g.sample)).map(p => (
            <div key={p.person} className="person">
              <b>{p.person}</b> <span className="dim">{p.company} · worst: {CAT_LABEL[p.worst]} ·
                checklist {checklistProgress(p.checklist)}/4</span>
              <div className="row">
                {([['disableAccount', 'Disable account'], ['revokeTokens', 'Revoke tokens'],
                  ['removeGroups', 'Remove groups'], ['verify', 'Verify access gone']] as const).map(([k, label]) => (
                  <label key={k} className="check"><input type="checkbox" checked={p.checklist[k]}
                    onChange={() => toggleCheck(p.person, k)} /> {label}</label>))}
              </div>
            </div>))
          : <p>No real people yet — checklists appear with real grants.</p>}
      </section>

      <section className="panel">
        <div className="row"><h2>Grants ({visible.length})</h2>
          <input className="search" placeholder="Search person, company, sponsor, system…"
            value={query} onChange={e => setQuery(e.target.value)} /></div>
        {visible.map(g => {
          const a = assess(g, now);
          return (
            <article key={g.id} className={`grant cat-${a.category}`}>
              <div className="grant-head">
                <strong>🪪 {g.person}</strong>{g.sample && <span className="sample">SAMPLE</span>}
                <span className="pill">{CAT_LABEL[a.category]}</span>
                <span className="dim">{g.company || 'company unknown'} · {g.systems.join(', ') || 'no system'} ·
                  {' '}{g.accessLevel} · sponsor {g.sponsor || '(sponsorless)'} · status {g.status}</span>
              </div>
              <p className="dim">Start {g.startAt?.slice(0, 10) ?? 'unknown'} · end{' '}
                {g.endState === 'dated' ? `${g.endAt!.slice(0, 10)} (${a.daysToExpiry}d)` : g.endState} ·
                {' '}last used {g.lastUsedAt?.slice(0, 10) ?? 'unknown'}
                {a.dormantDays != null ? ` (${a.dormantDays}d ago)` : ''} ·
                {' '}source {g.source} · checked {g.checkedAt.slice(0, 10)}</p>
              <ul>{a.findings.map(f => <li key={f.code}>{SEV_ICON[f.severity]} {f.label}</li>)}</ul>
              {g.extensions.length > 0 && <ul>{g.extensions.map(e => (
                <li key={e.id}>↪ Extended to {e.newEndAt.slice(0, 10)} — re-approved by {e.approvedBy}
                  {' '}on {e.approvedAt.slice(0, 10)}{e.reason ? ` (${e.reason})` : ''}</li>))}</ul>}
              {!g.sample && <div className="row">
                <button onClick={() => startEdit(g)}>Edit</button>
                {g.status !== 'revoked' && g.status !== 'expired' && <>
                  <button onClick={() => { setExtendId(extendId === g.id ? null : g.id); }}>Extend (re-approval)</button>
                  <button onClick={() => { if (confirm(`Revoke access for ${g.person}?`)) {
                    setState(s => revokeGrant(s, g.id)); setMsg(`Revoked ${g.person} — closed grants never alert.`); } }}>Revoke</button>
                </>}
                <button onClick={() => { if (confirm(`Delete grant for ${g.person}?`))
                  setState(s => ({ ...s, grants: s.grants.filter(x => x.id !== g.id) })); }}>Delete</button>
              </div>}
              {extendId === g.id && <form className="grid" onSubmit={e => { e.preventDefault(); submitExtend(g); }}>
                <label>New end date<input type="date" value={extForm.newEndAt}
                  onChange={e => setExtForm({ ...extForm, newEndAt: e.target.value })} /></label>
                <label>Re-approved by*<input value={extForm.approvedBy}
                  onChange={e => setExtForm({ ...extForm, approvedBy: e.target.value })} placeholder="sponsor name" /></label>
                <label>Reason<input value={extForm.reason}
                  onChange={e => setExtForm({ ...extForm, reason: e.target.value })} /></label>
                <button type="submit">Record extension</button>
              </form>}
            </article>);
        })}
        {!visible.length && <p>No grants match this filter.</p>}
      </section>
      <footer>Local-first · no login · zero AI calls · unknown never reads as safe.</footer>
    </main>
  );
}
