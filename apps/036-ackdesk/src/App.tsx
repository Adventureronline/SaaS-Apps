import { useEffect, useMemo, useState } from 'react';
import { allCoverage, evidenceCsv, evidenceMarkdown, exportBackup, hasReal, hasSample, importAcks, importBackup, importPeople, importPolicies, mergeAcks, mergePeople, mergePolicies, overdueByTeam, parseDate, purgeSample, reminderList, sampleState, sanitizeState, uid, type Ack, type Person, type Policy, type Preview, type State, type Status } from './lib';

const KEY = 'ackdesk-v1';
function load(): State {
  try { const raw = localStorage.getItem(KEY); if (raw) return sanitizeState(JSON.parse(raw)); } catch { /* sample */ }
  return sampleState();
}
function download(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
type Kind = 'people' | 'policies' | 'acks';

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [redact, setRedact] = useState(false);
  const [kind, setKind] = useState<Kind>('people');
  const [importText, setImportText] = useState('');
  const [preview, setPreview] = useState<{ kind: Kind; items: unknown[]; skipped: { row: number; reason: string }[] } | null>(null);
  const [polForm, setPolForm] = useState({ name: '', version: '', effective: '', owner: '', ackDueDays: '14' });
  const [perForm, setPerForm] = useState({ name: '', email: '', team: '', manager: '', status: 'active' as Status });
  const [ackForm, setAckForm] = useState({ personKey: '', policyName: '', version: '', ackedAt: '' });
  const [editPol, setEditPol] = useState<string | null>(null);
  const [editPer, setEditPer] = useState<string | null>(null);

  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { setMsg('Storage full — export a backup now.'); } }, [state]);
  const sampleOnly = hasSample(state) && !hasReal(state);
  const covs = useMemo(() => allCoverage(state, undefined, sampleOnly), [state, sampleOnly]);
  const realCovs = useMemo(() => allCoverage(state), [state]);
  const overdue = useMemo(() => overdueByTeam(covs), [covs]);

  const firstReal = (s: State) => hasSample(s) ? purgeSample(s) : s;
  function doPreview() {
    const p: Preview<unknown> = kind === 'people' ? importPeople(importText) : kind === 'policies' ? importPolicies(importText) : importAcks(importText);
    setPreview({ kind, items: p.items, skipped: p.skipped });
  }
  function confirmImport() {
    if (!preview) return;
    setState(s => {
      const base = firstReal(s);
      if (preview.kind === 'people') { const m = mergePeople(base.people, preview.items as Person[]); setMsg(`People: ${m.added} added, ${m.updated} updated, ${preview.skipped.length} skipped.`); return { ...base, people: m.list }; }
      if (preview.kind === 'policies') { const m = mergePolicies(base.policies, preview.items as Policy[]); setMsg(`Policies: ${m.added} added, ${m.updated} updated, ${preview.skipped.length} skipped.`); return { ...base, policies: m.list }; }
      const m = mergeAcks(base.acks, preview.items as Ack[]); setMsg(`Acknowledgements: ${m.added} added, ${m.duplicates} duplicates ignored, ${preview.skipped.length} skipped.`); return { ...base, acks: m.list };
    });
    setPreview(null); setImportText('');
  }
  function savePolicy() {
    if (!polForm.name.trim() || !polForm.version.trim()) { setMsg('Policy name and version are required.'); return; }
    const due = polForm.ackDueDays === '' ? null : Number(polForm.ackDueDays);
    const item: Policy = { id: editPol ?? uid(), name: polForm.name.trim(), version: polForm.version.trim(), effective: parseDate(polForm.effective), owner: polForm.owner.trim(), ackDueDays: due != null && Number.isFinite(due) && due >= 0 ? Math.round(due) : null, source: 'manual', checkedAt: new Date().toISOString() };
    setState(s => { const base = firstReal(s); return { ...base, policies: editPol ? base.policies.map(p => p.id === editPol ? item : p) : mergePolicies(base.policies, [item]).list }; });
    setPolForm({ name: '', version: '', effective: '', owner: '', ackDueDays: '14' }); setEditPol(null); setMsg('Policy saved. A new version resets the acknowledgement requirement.');
  }
  function savePerson() {
    if (!perForm.name.trim() && !perForm.email.trim()) { setMsg('Person name or email is required.'); return; }
    const item: Person = { id: editPer ?? (perForm.email.trim().toLowerCase() || uid()), name: perForm.name.trim() || perForm.email.trim(), email: perForm.email.trim().toLowerCase(), team: perForm.team.trim(), manager: perForm.manager.trim(), status: perForm.status, source: 'manual', checkedAt: new Date().toISOString() };
    setState(s => { const base = firstReal(s); return { ...base, people: editPer ? base.people.map(p => p.id === editPer ? item : p) : mergePeople(base.people, [item]).list }; });
    setPerForm({ name: '', email: '', team: '', manager: '', status: 'active' }); setEditPer(null); setMsg('Person saved.');
  }
  function saveAck() {
    if (!ackForm.personKey.trim() || !ackForm.policyName.trim() || !ackForm.version.trim()) { setMsg('Person, policy and version are required.'); return; }
    const item: Ack = { id: uid(), personKey: ackForm.personKey.trim().toLowerCase(), policyName: ackForm.policyName.trim(), version: ackForm.version.trim(), ackedAt: parseDate(ackForm.ackedAt), source: 'manual', checkedAt: new Date().toISOString() };
    setState(s => { const base = firstReal(s); const m = mergeAcks(base.acks, [item]); setMsg(m.added ? 'Acknowledgement recorded.' : 'Duplicate acknowledgement ignored.'); return { ...base, acks: m.list }; });
    setAckForm({ personKey: '', policyName: '', version: '', ackedAt: '' });
  }
  async function restore(file: File) {
    if (!confirm('Restore backup? This replaces current real data.')) return;
    try { setState(importBackup(await file.text())); setMsg('Backup restored.'); }
    catch { setMsg('That file is not a valid AckDesk backup — nothing changed.'); }
  }

  return <main>
    <header>
      <div className="stamp" aria-hidden="true"><span>ACK</span></div>
      <div>
        <h1>AckDesk</h1>
        <p>Who acknowledged the <b>current</b> policy version — and who only signed the old one?</p>
        <p className="dim">Local-first · no login · zero AI calls · sample data auto-purges on first real import</p>
      </div>
    </header>
    {sampleOnly && <div className="banner">Showing labelled SAMPLE data only — it never mixes into real metrics or exports. Import your roster, policies or acknowledgements and the sample disappears.</div>}
    {msg && <div className="msg" role="status">{msg}</div>}

    <section className="cards">
      {covs.length === 0 && <article className="card"><h2>No policies yet</h2><p className="dim">Add a policy below or import one. Coverage with no eligible people reads “unknown”, never 0%.</p></article>}
      {covs.map(c => <article className="card" key={c.policy.id}>
        <h2>{c.policy.name} <span className="ver">v{c.policy.version}</span></h2>
        <div className="big">{c.pct == null ? 'unknown' : c.pct + '%'}</div>
        <span className="meter"><span style={{ width: (c.pct ?? 0) + '%' }} /></span>
        <p>{c.compliant}/{c.eligible} eligible compliant · stale-version {c.stale} · never {c.never} · unknown-date {c.unknownDate} · future-date {c.futureDate}</p>
        <p className="dim">Effective {c.policy.effective ?? 'unknown'} · owner {c.policy.owner || 'unknown'} · due {c.dueDate ?? 'unknown'}{c.rows[0]?.daysToDue != null ? ` (${c.rows[0].daysToDue < 0 ? Math.abs(c.rows[0].daysToDue) + 'd overdue' : c.rows[0].daysToDue + 'd left'})` : ''}</p>
        <p className="dim">Excluded: {c.leaversExcluded} leaver(s) · {c.unknownStatus} unknown-status (flagged, not counted)</p>
        <ul className="checklist">
          {c.rows.map(r => <li key={r.person.id} className={r.state}>
            <span className="box">{r.state === 'compliant' ? '✓' : r.state === 'stale-version' ? '↺' : '!'}</span>
            <b>{r.person.name}</b> <span className="dim">{r.person.team || 'unknown team'} · {r.state}{r.ackedVersion ? ` (v${r.ackedVersion}${r.ackedAt ? ', ' + r.ackedAt : ', date unknown'})` : ''}{r.overdue ? ' · OVERDUE' : ''}</span>
          </li>)}
        </ul>
      </article>)}
    </section>

    {overdue.length > 0 && <section><h2>Overdue by team / manager</h2>
      <ul>{overdue.map(g => <li key={g.team + g.manager}><b>{g.team}</b> · manager {g.manager} — {g.count} overdue acknowledgement(s): {g.names.join(', ')}</li>)}</ul>
    </section>}

    <section><h2>Import (preview first)</h2>
      <p className="dim">CSV/JSON/NDJSON. People: HR aliases (employee_id, full_name, work_email, department, manager, employment_status). Policies: name, version, effective, owner, ack_due_days. Acknowledgements: email, policy, version, acknowledged_at. Secret-named columns are dropped.</p>
      <div className="row">
        {(['people', 'policies', 'acks'] as Kind[]).map(k => <button key={k} aria-pressed={kind === k} onClick={() => { setKind(k); setPreview(null); }}>{k === 'acks' ? 'acknowledgements' : k}</button>)}
        <label className="file">Choose file<input type="file" accept=".csv,.json,.ndjson,.txt,.tsv" onChange={async e => { const f = e.target.files?.[0]; if (f) setImportText(await f.text()); }} /></label>
      </div>
      <textarea rows={6} value={importText} onChange={e => setImportText(e.target.value)} placeholder={kind === 'people' ? 'employee_id,full_name,work_email,department,manager,employment_status' : kind === 'policies' ? 'policy,version,effective,owner,ack_due_days' : 'email,policy,version,acknowledged_at'} />
      <div className="row"><button onClick={doPreview}>Preview import</button></div>
      {preview && <div className="preview">
        <p><b>{preview.items.length}</b> row(s) ready · <b>{preview.skipped.length}</b> skipped</p>
        {preview.skipped.slice(0, 8).map((s, i) => <p className="dim" key={i}>Row {s.row}: {s.reason}</p>)}
        <div className="row"><button onClick={confirmImport}>Confirm import</button><button onClick={() => setPreview(null)}>Cancel</button></div>
      </div>}
    </section>

    <section className="grid">
      <article><h2>{editPol ? 'Edit policy' : 'Add policy / new version'}</h2>
        <div className="form">
          <input placeholder="Policy name" value={polForm.name} onChange={e => setPolForm({ ...polForm, name: e.target.value })} />
          <input placeholder="Version (e.g. 2.0)" value={polForm.version} onChange={e => setPolForm({ ...polForm, version: e.target.value })} />
          <label>Effective <input type="date" value={polForm.effective} onChange={e => setPolForm({ ...polForm, effective: e.target.value })} /></label>
          <input placeholder="Owner" value={polForm.owner} onChange={e => setPolForm({ ...polForm, owner: e.target.value })} />
          <label>Ack due within days <input type="number" min="0" value={polForm.ackDueDays} onChange={e => setPolForm({ ...polForm, ackDueDays: e.target.value })} /></label>
          <button onClick={savePolicy}>{editPol ? 'Save changes' : 'Add policy'}</button>
        </div>
        <ul>{state.policies.map(p => <li key={p.id} className={p.sample ? 'sampleRow' : ''}>{p.name} v{p.version} <span className="dim">eff. {p.effective ?? 'unknown'} · {p.source}</span>{' '}
          <button onClick={() => { setEditPol(p.id); setPolForm({ name: p.name, version: p.version, effective: p.effective ?? '', owner: p.owner, ackDueDays: p.ackDueDays == null ? '' : String(p.ackDueDays) }); }}>Edit</button>{' '}
          <button onClick={() => { if (confirm(`Delete ${p.name} v${p.version}?`)) setState(s => ({ ...s, policies: s.policies.filter(x => x.id !== p.id) })); }}>Delete</button></li>)}</ul>
      </article>
      <article><h2>{editPer ? 'Edit person' : 'Add person'}</h2>
        <div className="form">
          <input placeholder="Full name" value={perForm.name} onChange={e => setPerForm({ ...perForm, name: e.target.value })} />
          <input placeholder="Work email" value={perForm.email} onChange={e => setPerForm({ ...perForm, email: e.target.value })} />
          <input placeholder="Team" value={perForm.team} onChange={e => setPerForm({ ...perForm, team: e.target.value })} />
          <input placeholder="Manager" value={perForm.manager} onChange={e => setPerForm({ ...perForm, manager: e.target.value })} />
          <select value={perForm.status} onChange={e => setPerForm({ ...perForm, status: e.target.value as Status })}>
            <option value="active">active</option><option value="leaver">leaver (excluded)</option><option value="unknown">unknown (flagged)</option>
          </select>
          <button onClick={savePerson}>{editPer ? 'Save changes' : 'Add person'}</button>
        </div>
        <ul>{state.people.slice(0, 60).map(p => <li key={p.id} className={p.sample ? 'sampleRow' : ''}>{p.name} <span className="dim">{p.team || 'unknown team'} · {p.status}</span>{' '}
          <button onClick={() => { setEditPer(p.id); setPerForm({ name: p.name, email: p.email, team: p.team, manager: p.manager, status: p.status }); }}>Edit</button>{' '}
          <button onClick={() => { if (confirm(`Delete ${p.name}?`)) setState(s => ({ ...s, people: s.people.filter(x => x.id !== p.id) })); }}>Delete</button></li>)}</ul>
        {state.people.length > 60 && <p className="dim">…and {state.people.length - 60} more (all counted in coverage).</p>}
      </article>
      <article><h2>Record acknowledgement</h2>
        <div className="form">
          <input placeholder="Person email or id" value={ackForm.personKey} onChange={e => setAckForm({ ...ackForm, personKey: e.target.value })} />
          <input placeholder="Policy name" value={ackForm.policyName} onChange={e => setAckForm({ ...ackForm, policyName: e.target.value })} />
          <input placeholder="Version acknowledged" value={ackForm.version} onChange={e => setAckForm({ ...ackForm, version: e.target.value })} />
          <label>Acknowledged at <input type="date" value={ackForm.ackedAt} onChange={e => setAckForm({ ...ackForm, ackedAt: e.target.value })} /></label>
          <button onClick={saveAck}>Record</button>
          <p className="dim">No date = unknown-date: recorded, but never counted compliant.</p>
        </div>
      </article>
    </section>

    <section><h2>Evidence & reminders</h2>
      <label className="row"><input type="checkbox" checked={redact} onChange={e => setRedact(e.target.checked)} /> Redact names/emails in exports (PII)</label>
      <div className="row">
        <button onClick={() => download('ackdesk-evidence.md', evidenceMarkdown(realCovs, redact), 'text/markdown')}>Evidence pack (.md)</button>
        <button onClick={() => download('ackdesk-evidence.csv', evidenceCsv(realCovs, redact), 'text/csv')}>Evidence (.csv)</button>
        <button onClick={() => download('ackdesk-reminders.md', reminderList(realCovs, redact), 'text/markdown')}>Reminder list</button>
        <button onClick={() => download('ackdesk-backup.json', exportBackup(state), 'application/json')}>Export backup</button>
        <label className="file">Restore backup<input type="file" accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) restore(f); }} /></label>
        {hasSample(state) && hasReal(state) && <button onClick={() => setState(purgeSample(state))}>Clear sample</button>}
        <button onClick={() => { if (confirm('Replace everything with labelled sample data?')) setState(sampleState()); }}>Reload sample</button>
        <button onClick={() => { if (confirm('Delete ALL AckDesk data on this device?')) setState({ policies: [], people: [], acks: [] }); }}>Clear all</button>
      </div>
      <p className="dim">Exports contain real data only — sample rows never export. Provenance (source + checked-at) is kept on every record and in backups.</p>
    </section>
    <footer>AckDesk v0.1.0 · App #36 · Tier B · unsigned/debug-signed installers (free-only)</footer>
  </main>;
}
