import { useEffect, useMemo, useRef, useState } from 'react';
import { DOC_TYPES, TYPE_LABEL, addDocument, addSupplier, chaseList, compliance, evidenceCsv,
  evidenceMarkdown, expiryIcs, exportBackup, importBackup, localToday, looksSecret, mergeImport,
  metrics, nowIso, parseImport, realDocs, realSuppliers, requiredFor, sampleState, sanitizeState,
  supplierKey, templateFor, uid, type Category, type DocStatus, type DocType, type ExpiryState,
  type ImportResult, type State, type Supplier, type SupplierDoc } from './lib';

const KEY = 'supplierpapers-v1';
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
  complete: '✅ Complete', expiring: '⏳ Expiring ≤30d', expired: '🚨 Expired document',
  missing: '🗂 Missing document', unknown: '❓ Unknown — verify',
};
const SEV_ICON = { critical: '🚨', high: '🔴', medium: '🟠', info: '🔵' } as const;
const REQ_ICON = { ok: '✅', expiring: '⏳', expired: '🚨', missing: '🗂', unknown: '❓' } as const;
const emptySupForm = () => ({ name: '', category: '', contact: '', required: '' });
const emptyDocForm = () => ({ supplierName: '', type: 'insurance' as DocType, issuer: '',
  reference: '', issuedAt: '', expiryAt: '', expiryState: 'dated' as ExpiryState,
  status: 'active' as DocStatus });

export default function App() {
  const [state, setState] = useState<State>(load);
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState<'all' | Category>('all');
  const [query, setQuery] = useState('');
  const [fullSnapshot, setFullSnapshot] = useState(false);
  const [preview, setPreview] = useState<{ result: ImportResult; name: string } | null>(null);
  const [supForm, setSupForm] = useState(emptySupForm);
  const [editSupId, setEditSupId] = useState<string | null>(null);
  const [docForm, setDocForm] = useState(emptyDocForm);
  const [editDocId, setEditDocId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const backupRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); }
    catch { setMsg('⚠ Storage full — export a backup now.'); }
  }, [state]);

  const now = useMemo(() => new Date(), [state]);
  const m = metrics(state, now);
  const chase = chaseList(state, now);
  const hasSample = state.suppliers.some(s => s.sample) || state.documents.some(d => d.sample);
  const compliances = state.suppliers.map(s => compliance(s, state.documents, now));
  const visible = compliances
    .filter(c => filter === 'all' || c.category === filter)
    .filter(c => !query || `${c.supplier.name} ${c.supplier.category} ${c.supplier.contact}`
      .toLowerCase().includes(query.toLowerCase()));

  async function onImportFile(file: File) {
    const r = parseImport(await file.text(), `import:${file.name}`);
    if (!r.suppliers.length && !r.documents.length) {
      setMsg(`Nothing to import. Skipped ${r.skipped}. ${r.reasons.slice(0, 3).join('; ')}`); return;
    }
    setPreview({ result: r, name: file.name });
    const { diff } = mergeImport(state, r, fullSnapshot);
    setMsg(`Preview ${file.name}: ${r.suppliers.length} suppliers, ${r.documents.length} documents `
      + `(skipped ${r.skipped}, duplicates ${r.duplicates}, secrets redacted/refused ${r.redacted}). `
      + `Diff: +${diff.added.length} new, ${diff.changed.length} changed, ${diff.removed.length} removed`
      + `${fullSnapshot ? ' (will drop)' : ' (kept — partial import)'}, ${diff.unchanged} unchanged.`
      + (r.reasons.length ? ` ${r.reasons.slice(0, 3).join('; ')}` : ''));
  }
  function applyPreview() {
    if (!preview) return;
    setState(mergeImport(state, preview.result, fullSnapshot).state);
    setMsg(`Imported from ${preview.name}${hasSample ? ' — SAMPLE data purged' : ''}.`);
    setPreview(null);
  }
  function submitSupplier(e: React.FormEvent) {
    e.preventDefault();
    if (!supForm.name.trim()) { setMsg('Supplier name is required.'); return; }
    if ([supForm.name, supForm.category, supForm.contact].some(v => looksSecret(v))) {
      setMsg('Secret-shaped values are refused.'); return;
    }
    const requiredTypes = supForm.required.trim()
      ? supForm.required.split(',').map(t => t.trim().toLowerCase())
          .filter((t): t is DocType => (DOC_TYPES as string[]).includes(t))
      : null;
    if (supForm.required.trim() && !requiredTypes?.length) {
      setMsg(`Required types must be from: ${DOC_TYPES.join(', ')}.`); return;
    }
    const base: Supplier = { id: editSupId ?? uid(), name: supForm.name.trim(),
      category: supForm.category.trim(), contact: supForm.contact.trim(),
      requiredTypes: requiredTypes?.length ? requiredTypes : null,
      source: 'manual', checkedAt: nowIso() };
    if (editSupId) {
      setState(s => ({ ...s, suppliers: s.suppliers.map(x => x.id === editSupId
        ? { ...base, source: x.source } : x) }));
      setMsg(`Updated ${base.name}.`);
    } else {
      setState(s => addSupplier(s, base));
      setMsg(`Added ${base.name}${hasSample ? ' — SAMPLE data purged' : ''}. Required: ${requiredFor(base).map(t => TYPE_LABEL[t]).join(', ')}.`);
    }
    setEditSupId(null); setSupForm(emptySupForm());
  }
  function submitDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!docForm.supplierName.trim()) { setMsg('Supplier name is required for a document.'); return; }
    if ([docForm.supplierName, docForm.issuer, docForm.reference].some(v => looksSecret(v))) {
      setMsg('Secret-shaped values are refused — never paste tokens or passwords here.'); return;
    }
    if (docForm.expiryState === 'dated' && !docForm.expiryAt) {
      setMsg('Pick an expiry date, or explicitly choose “no expiry” / “unknown” — blank is never silently compliant.'); return;
    }
    const existing = state.suppliers.find(s => !s.sample
      && supplierKey(s.name) === supplierKey(docForm.supplierName));
    const base: SupplierDoc = { id: editDocId ?? uid(),
      supplierId: existing?.id ?? uid(), supplierName: docForm.supplierName.trim(),
      type: docForm.type, title: '', issuer: docForm.issuer.trim(),
      reference: docForm.reference.trim(),
      issuedAt: docForm.issuedAt ? new Date(docForm.issuedAt).toISOString() : null,
      expiryAt: docForm.expiryState === 'dated' && docForm.expiryAt
        ? new Date(docForm.expiryAt).toISOString() : null,
      expiryState: docForm.expiryState, status: docForm.status,
      source: 'manual', checkedAt: nowIso() };
    if (editDocId) {
      setState(s => ({ ...s, documents: s.documents.map(d => d.id === editDocId
        ? { ...base, supplierId: d.supplierId, source: d.source } : d) }));
      setMsg(`Updated ${TYPE_LABEL[base.type]} for ${base.supplierName}.`);
    } else {
      setState(s => addDocument(s, base));
      setMsg(`Added ${TYPE_LABEL[base.type]} for ${base.supplierName}${hasSample ? ' — SAMPLE data purged' : ''}.`);
    }
    setEditDocId(null); setDocForm(emptyDocForm());
  }
  function startEditSupplier(s: Supplier) {
    if (s.sample) { setMsg('SAMPLE suppliers are read-only — import or add a real supplier to replace them.'); return; }
    setEditSupId(s.id);
    setSupForm({ name: s.name, category: s.category, contact: s.contact,
      required: s.requiredTypes?.join(', ') ?? '' });
  }
  function startEditDoc(d: SupplierDoc) {
    if (d.sample) { setMsg('SAMPLE documents are read-only.'); return; }
    setEditDocId(d.id);
    setDocForm({ supplierName: d.supplierName, type: d.type === 'unknown' ? 'other' : d.type,
      issuer: d.issuer, reference: d.reference, issuedAt: d.issuedAt?.slice(0, 10) ?? '',
      expiryAt: d.expiryAt?.slice(0, 10) ?? '', expiryState: d.expiryState, status: d.status });
  }

  return (
    <main>
      <header>
        <div className="folder" aria-hidden="true"><span>🗂️</span><i className="tab" /></div>
        <div>
          <h1>SupplierPapers</h1>
          <p>Every supplier folder, complete. Missing or expired papers are findings,
            unknown expiry is never compliant, superseded copies never count.</p>
        </div>
      </header>
      {hasSample && <p className="banner">Showing <b>SAMPLE</b> suppliers (labelled, excluded from metrics &amp; exports).
        Import a document register or add a real supplier and the sample is purged.</p>}
      {msg && <p className="msg" role="status">{msg}</p>}

      <section className="cards">
        {m ? (Object.keys(CAT_LABEL) as Category[]).map(c => (
          <button key={c} className={`card cat-${c} ${filter === c ? 'active' : ''}`}
            onClick={() => setFilter(filter === c ? 'all' : c)}>
            <strong>{m.counts[c]}</strong><span>{CAT_LABEL[c]}</span>
          </button>)) : <div className="card"><strong>—</strong><span>No real suppliers yet (unknown, not zero)</span></div>}
      </section>
      {m && <p className="dim">{m.total} real suppliers · {m.documents} documents</p>}

      <section className="panel">
        <h2>Import supplier documents</h2>
        <p>CSV / JSON / NDJSON rows: supplier/vendor, category, contact, document type
          (insurance, ISO, tax, NDA, audit), issuer, reference/policy number, issued/expiry dates, status.
          A blank expiry column means <b>no expiry</b>; a missing column means <b>unknown</b> — never compliant.
          Required sets come from the category template (e.g. manufacturing: insurance, ISO, tax, audit)
          unless a row lists required_types. Bad rows counted, secrets redacted/refused, preview before applying.</p>
        <label className="check"><input type="checkbox" checked={fullSnapshot}
          onChange={e => setFullSnapshot(e.target.checked)} /> Full snapshot — documents missing from this import are removed</label>
        <div className="row">
          <button onClick={() => fileRef.current?.click()}>📥 Import file</button>
          <input ref={fileRef} type="file" accept=".csv,.json,.ndjson,.txt" hidden
            onChange={e => { const f = e.target.files?.[0]; if (f) onImportFile(f); e.target.value = ''; }} />
          {preview && <>
            <button onClick={applyPreview}>✅ Apply import ({preview.result.documents.length} docs)</button>
            <button onClick={() => { setPreview(null); setMsg('Import cancelled — nothing changed.'); }}>Cancel</button>
          </>}
          <button onClick={() => download('supplierpapers-evidence.md', evidenceMarkdown(state))}>📋 Evidence pack (.md)</button>
          <button onClick={() => download('supplierpapers-evidence.csv', evidenceCsv(state))}>🧾 Evidence pack (.csv)</button>
          <button onClick={() => {
            const { ics, events, excluded } = expiryIcs(state);
            download('supplierpapers-expiry.ics', ics);
            setMsg(`Calendar: ${events} expiry reminders (30-day alarm); ${excluded} documents excluded (superseded/revoked, no/unknown expiry, or already expired).`);
          }}>📅 Expiry reminders (.ics)</button>
          <button onClick={() => download('supplierpapers-backup.json', exportBackup(state))}>💾 Backup</button>
          <button onClick={() => backupRef.current?.click()}>♻ Restore backup</button>
          <input ref={backupRef} type="file" accept=".json" hidden onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
            const restored = importBackup(await f.text());
            if (!restored) { setMsg('That file is not a SupplierPapers backup.'); return; }
            if (confirm('Replace current suppliers/documents with this backup?')) { setState(restored); setMsg('Backup restored.'); }
          }} />
          {!hasSample && realSuppliers(state).length > 0 &&
            <button onClick={() => { if (confirm('Reload SAMPLE suppliers? This replaces the current view.')) setState(sampleState()); }}>Reload SAMPLE</button>}
        </div>
      </section>

      <section className="panel">
        <h2>{editSupId ? 'Edit supplier' : 'Add supplier'}</h2>
        <form onSubmit={submitSupplier} className="grid">
          <label>Name*<input value={supForm.name} onChange={e => setSupForm({ ...supForm, name: e.target.value })} placeholder="Acme Components" /></label>
          <label>Category<input value={supForm.category} onChange={e => setSupForm({ ...supForm, category: e.target.value })}
            placeholder="manufacturing / software / logistics…" /></label>
          <label>Contact<input value={supForm.contact} onChange={e => setSupForm({ ...supForm, contact: e.target.value })} /></label>
          <label>Required types (blank = template: {templateFor(supForm.category).join(', ')})
            <input value={supForm.required} onChange={e => setSupForm({ ...supForm, required: e.target.value })}
              placeholder="insurance, iso, tax, audit" /></label>
          <button type="submit">{editSupId ? 'Save changes' : 'Add supplier'}</button>
          {editSupId && <button type="button" onClick={() => { setEditSupId(null); setSupForm(emptySupForm()); }}>Cancel edit</button>}
        </form>
        <h2>{editDocId ? 'Edit document' : 'Add document'}</h2>
        <form onSubmit={submitDoc} className="grid">
          <label>Supplier*<input value={docForm.supplierName} list="suppliers"
            onChange={e => setDocForm({ ...docForm, supplierName: e.target.value })} />
            <datalist id="suppliers">{realSuppliers(state).map(s => <option key={s.id} value={s.name} />)}</datalist></label>
          <label>Type<select value={docForm.type} onChange={e => setDocForm({ ...docForm, type: e.target.value as DocType })}>
            {DOC_TYPES.map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></label>
          <label>Issuer<input value={docForm.issuer} onChange={e => setDocForm({ ...docForm, issuer: e.target.value })} /></label>
          <label>Reference<input value={docForm.reference} onChange={e => setDocForm({ ...docForm, reference: e.target.value })} /></label>
          <label>Status<select value={docForm.status} onChange={e => setDocForm({ ...docForm, status: e.target.value as DocStatus })}>
            <option value="active">active</option><option value="superseded">superseded</option>
            <option value="expired">expired</option><option value="revoked">revoked</option>
            <option value="unknown">unknown</option></select></label>
          <label>Issued<input type="date" value={docForm.issuedAt} onChange={e => setDocForm({ ...docForm, issuedAt: e.target.value })} /></label>
          <label>Expiry<select value={docForm.expiryState} onChange={e => setDocForm({ ...docForm, expiryState: e.target.value as ExpiryState })}>
            <option value="dated">has expiry date</option><option value="none">no expiry (verify)</option>
            <option value="unknown">unknown (never compliant)</option></select></label>
          {docForm.expiryState === 'dated' &&
            <label>Expiry date<input type="date" value={docForm.expiryAt} min={localToday()}
              onChange={e => setDocForm({ ...docForm, expiryAt: e.target.value })} /></label>}
          <button type="submit">{editDocId ? 'Save changes' : 'Add document'}</button>
          {editDocId && <button type="button" onClick={() => { setEditDocId(null); setDocForm(emptyDocForm()); }}>Cancel edit</button>}
        </form>
      </section>

      <section className="panel">
        <h2>Chase list (grouped by supplier, worst first)</h2>
        {chase.length ? chase.map(c => (
          <p key={c.supplier.id}><b>{c.supplier.name}</b> ({CAT_LABEL[c.category]})
            {c.supplier.contact ? ` — ${c.supplier.contact}` : ' — no contact'}:{' '}
            {c.findings.filter(f => f.severity !== 'info').map(f => f.label).join('; ') || 'see findings'}</p>
        )) : <p>Nothing to chase — every real supplier folder is complete (or no real suppliers yet).</p>}
      </section>

      <section className="panel">
        <div className="row"><h2>Supplier folders ({visible.length})</h2>
          <input className="search" placeholder="Search supplier, category, contact…"
            value={query} onChange={e => setQuery(e.target.value)} /></div>
        {visible.map(c => {
          const s = c.supplier;
          const docs = state.documents.filter(d => d.supplierId === s.id
            || supplierKey(d.supplierName) === supplierKey(s.name));
          return (
            <article key={s.id} className={`folder-card cat-${c.category}`}>
              <div className="grant-head">
                <strong>📁 {s.name}</strong>{s.sample && <span className="sample">SAMPLE</span>}
                <span className="pill">{CAT_LABEL[c.category]}</span>
                <span className="dim">{s.category || 'category unknown'} · contact {s.contact || '(none)'} ·
                  {' '}required: {c.required.map(t => TYPE_LABEL[t]).join(', ')}</span>
              </div>
              <ul className="reqs">{c.results.map(r => (
                <li key={r.type}>{REQ_ICON[r.state]} <b>{TYPE_LABEL[r.type]}</b>: {r.state}
                  {r.doc ? ` — ${r.doc.issuer || 'issuer unknown'}, ref ${r.doc.reference || '—'}, expiry ${
                    r.doc.expiryState === 'dated' ? `${r.doc.expiryAt!.slice(0, 10)} (${r.daysToExpiry}d)` : r.doc.expiryState
                  }, status ${r.doc.status}` : ' — no current document'}</li>))}
              </ul>
              {c.findings.length > 0 && <ul>{c.findings.map((f, i) =>
                <li key={i}>{SEV_ICON[f.severity]} {f.label}</li>)}</ul>}
              {docs.length > 0 && <div className="docs">{docs.map(d => (
                <div key={d.id} className="doc-row">
                  <span>📄 {TYPE_LABEL[d.type]} · {d.issuer || 'issuer unknown'} · ref {d.reference || '—'} ·
                    {' '}expiry {d.expiryState === 'dated' ? d.expiryAt!.slice(0, 10) : d.expiryState} · {d.status}
                    {' '}· source {d.source} · checked {d.checkedAt.slice(0, 10)}</span>
                  {!d.sample && <span className="row inline">
                    <button onClick={() => startEditDoc(d)}>Edit</button>
                    <button onClick={() => { if (confirm(`Delete this ${TYPE_LABEL[d.type]} document?`))
                      setState(st => ({ ...st, documents: st.documents.filter(x => x.id !== d.id) })); }}>Delete</button>
                  </span>}
                </div>))}</div>}
              {!s.sample && <div className="row">
                <button onClick={() => startEditSupplier(s)}>Edit supplier</button>
                <button onClick={() => { if (confirm(`Delete supplier ${s.name} and its documents?`))
                  setState(st => ({ suppliers: st.suppliers.filter(x => x.id !== s.id),
                    documents: st.documents.filter(d => d.supplierId !== s.id
                      && supplierKey(d.supplierName) !== supplierKey(s.name)) })); }}>Delete supplier</button>
              </div>}
            </article>);
        })}
        {!visible.length && <p>No supplier folders match this filter.</p>}
        <p className="dim">{realDocs(state).length} real documents tracked.</p>
      </section>
      <footer>Local-first · no login · zero AI calls · unknown never reads as compliant.</footer>
    </main>
  );
}
