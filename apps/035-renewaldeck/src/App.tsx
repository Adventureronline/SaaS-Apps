import { useEffect, useMemo, useRef, useState } from 'react';
import { Contract, ImportResult, Status, contractState, decisionDeadline, diffDays, duplicateWarnings,
  exportBackup, exposure, fmtMoney, mergeContracts, negotiationBrief, parseImport, realOnly,
  redactSecrets, renewalIcs, restoreBackup, safeLink, sampleContracts, sanitizeState, todayLocal, uid, upliftCheck } from './lib';
const KEY = 'renewaldeck-v1'; const today = todayLocal();
const blank = (): Contract => ({ id: uid(), counterparty: '', type: 'SaaS', startDate: '', endDate: '', noticeDays: null,
  autoRenew: null, autoRenewTermMonths: null, annualValue: null, currency: 'USD', upliftCapPct: null,
  proposedAnnualValue: null, owner: '', status: 'active', link: '', notes: '', source: 'manual', checkedAt: new Date().toISOString() } as Contract);
function download(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
const stateLabel: Record<string, string> = { safe: 'Safe', 'decide-now': 'Decide now', 'notice-window-missed': 'Notice window missed',
  expired: 'Expired', terminated: 'Terminated', 'notice-given': 'Notice given', unknown: 'Unknown — check notice/end' };
export default function App() {
  const [contracts, setContracts] = useState<Contract[]>(() => {
    try { const raw = localStorage.getItem(KEY); return raw ? sanitizeState(JSON.parse(raw), today) : sampleContracts(today); }
    catch { return sampleContracts(today); } });
  const [form, setForm] = useState<Contract>(blank());
  const [editing, setEditing] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [msg, setMsg] = useState(''); const [filter, setFilter] = useState('all'); const [search, setSearch] = useState('');
  const fileRef = useRef<HTMLInputElement>(null); const restoreRef = useRef<HTMLInputElement>(null);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(contracts)); } catch { setMsg('Storage full — export a backup now.'); } }, [contracts]);
  const hasSample = contracts.some(c => c.sample);
  const exp = useMemo(() => exposure(contracts, today), [contracts]);
  const dups = useMemo(() => duplicateWarnings(contracts), [contracts]);
  const visible = contracts.filter(c => (filter === 'all' || contractState(c, today) === filter) &&
    (c.counterparty + c.type + c.owner).toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => (decisionDeadline(a) ?? '9999') < (decisionDeadline(b) ?? '9999') ? -1 : 1);
  const counts = useMemo(() => { const m: Record<string, number> = {}; realOnly(contracts).forEach(c => { const s = contractState(c, today); m[s] = (m[s] ?? 0) + 1; }); return m; }, [contracts]);
  const set = (k: keyof Contract, v: any) => setForm(f => ({ ...f, [k]: v }));
  const numField = (k: keyof Contract) => (e: any) => set(k, e.target.value === '' ? null : Number(e.target.value));
  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form.counterparty.trim()) { setMsg('Counterparty is required.'); return; }
    if (form.endDate && form.startDate && form.endDate < form.startDate) { setMsg('End date is before start date.'); return; }
    if ((form.noticeDays ?? 0) < 0 || (form.annualValue ?? 0) < 0) { setMsg('Notice/value cannot be negative.'); return; }
    const clean: Contract = { ...form, counterparty: redactSecrets(form.counterparty.trim()), owner: redactSecrets(form.owner),
      notes: redactSecrets(form.notes), link: safeLink(form.link), startDate: form.startDate || null, endDate: form.endDate || null,
      currency: (form.currency || 'UNKNOWN').toUpperCase(), sample: undefined, checkedAt: new Date().toISOString() };
    if (editing) {
      if (contracts.find(c => c.id === editing)?.sample) { setMsg('Sample contracts cannot be edited into real data — add a real contract instead.'); return; }
      setContracts(cs => cs.map(c => c.id === editing ? clean : c)); setMsg('Contract updated.');
    } else { setContracts(cs => [...realOnly(cs), clean]); setMsg(hasSample ? 'Added. SAMPLE contracts purged.' : 'Contract added.'); }
    if (form.link && !clean.link) setMsg('Unsafe link dropped (http/https only).');
    setForm(blank()); setEditing(null);
  }
  function edit(c: Contract) {
    if (c.sample) { setMsg('Sample contracts cannot be edited into real data — add a real contract instead.'); return; }
    setForm({ ...c, startDate: c.startDate ?? '', endDate: c.endDate ?? '' } as Contract); setEditing(c.id); window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  async function onImportFile(f: File) { setPreview(parseImport(await f.text(), `import:${f.name}`)); }
  function commitImport() {
    if (!preview) return;
    const merged = mergeContracts(realOnly(contracts), preview.contracts);
    setContracts(merged.contracts);
    setMsg(`Import: ${merged.added} added, ${merged.updated} updated, ${merged.unchanged} unchanged (dedupe), ${preview.skipped.length} skipped.${hasSample && merged.added ? ' SAMPLE purged.' : ''}`);
    setPreview(null);
  }
  async function onRestore(f: File) {
    if (!confirm('Replace current contracts with this backup?')) return;
    try { const r = restoreBackup(await f.text()); setContracts(r); setMsg(`Restored ${r.length} contracts.`); }
    catch (err: any) { setMsg(`Restore failed: ${err.message}`); }
  }
  return <main>
    <header className="hero"><div className="fan" aria-hidden="true"><span /><span /><span /></div>
      <div><h1>RenewalDeck</h1>
      <p>Contract &amp; renewal tracker. The real date is the <b>decision deadline</b> — end date minus notice period. Miss it and auto-renew locks you in.</p>
      {hasSample && <p className="sample-banner">SAMPLE contracts shown — labelled, excluded from totals/exports, auto-purged on your first real contract or import.</p>}</div>
    </header>
    <section className="stats">
      <div className="stat bad"><b>{counts['notice-window-missed'] ?? 0}</b><span>notice window missed</span></div>
      <div className="stat warn"><b>{counts['decide-now'] ?? 0}</b><span>decide now (≤30d)</span></div>
      <div className="stat"><b>{counts['unknown'] ?? 0}</b><span>unknown deadline</span></div>
      <div className="stat"><b>{Object.entries(exp.byCurrency).map(([c, v]) => fmtMoney(v, c)).join(' · ') || 'unknown'}</b><span>auto-renew exposure{exp.unknownCount ? ` (+${exp.unknownCount} unknown)` : ''}</span></div>
    </section>
    {dups.length > 0 && <p className="alert">Possible duplicates: {dups.map(d => d.label).join('; ')}</p>}
    {msg && <p className="msg" role="status">{msg}</p>}
    <section className="panel"><h2>{editing ? 'Edit contract' : 'Add contract'}</h2>
      <form onSubmit={save} className="form">
        <label>Counterparty<input required value={form.counterparty} onChange={e => set('counterparty', e.target.value)} placeholder="Vendor / landlord / customer" /></label>
        <label>Type<input value={form.type} onChange={e => set('type', e.target.value)} placeholder="SaaS, lease, MSA…" /></label>
        <label>Start<input type="date" value={form.startDate ?? ''} onChange={e => set('startDate', e.target.value)} /></label>
        <label>End / renewal<input type="date" value={form.endDate ?? ''} onChange={e => set('endDate', e.target.value)} /></label>
        <label>Notice days<input type="number" min="0" value={form.noticeDays ?? ''} onChange={numField('noticeDays')} placeholder="unknown if blank" /></label>
        <label>Auto-renew<select value={form.autoRenew == null ? '' : String(form.autoRenew)} onChange={e => set('autoRenew', e.target.value === '' ? null : e.target.value === 'true')}>
          <option value="">unknown</option><option value="true">yes</option><option value="false">no</option></select></label>
        <label>Renewal term (months)<input type="number" min="0" value={form.autoRenewTermMonths ?? ''} onChange={numField('autoRenewTermMonths')} /></label>
        <label>Annual value<input type="number" min="0" step="any" value={form.annualValue ?? ''} onChange={numField('annualValue')} /></label>
        <label>Currency<input value={form.currency} onChange={e => set('currency', e.target.value.toUpperCase())} maxLength={3} /></label>
        <label>Uplift cap %<input type="number" min="0" step="any" value={form.upliftCapPct ?? ''} onChange={numField('upliftCapPct')} placeholder="unknown if blank" /></label>
        <label>Proposed new annual value<input type="number" min="0" step="any" value={form.proposedAnnualValue ?? ''} onChange={numField('proposedAnnualValue')} /></label>
        <label>Owner<input value={form.owner} onChange={e => set('owner', e.target.value)} /></label>
        <label>Status<select value={form.status} onChange={e => set('status', e.target.value as Status)}>
          <option value="active">active</option><option value="notice-given">notice given</option>
          <option value="terminated">terminated</option><option value="draft">draft</option><option value="unknown">unknown</option></select></label>
        <label>Document link (http/https)<input value={form.link} onChange={e => set('link', e.target.value)} placeholder="https://…" /></label>
        <label className="wide">Notes<input value={form.notes} onChange={e => set('notes', e.target.value)} /></label>
        <div className="actions"><button type="submit">{editing ? 'Save changes' : 'Add contract'}</button>
          {editing && <button type="button" onClick={() => { setForm(blank()); setEditing(null); }}>Cancel edit</button>}</div>
      </form></section>
    <section className="panel"><h2>Import / export</h2>
      <div className="actions">
        <button onClick={() => fileRef.current?.click()}>Import CSV/JSON…</button>
        <input ref={fileRef} type="file" accept=".csv,.json,.tsv,.txt" hidden onChange={e => e.target.files?.[0] && onImportFile(e.target.files[0])} />
        <button onClick={() => { const r = renewalIcs(contracts, today); download('renewaldeck-decisions.ics', r.ics, 'text/calendar'); setMsg(`Calendar: ${r.included} decision deadlines, ${r.unknownDeadline} unknown (excluded, never guessed).`); }}>Renewal calendar (.ics)</button>
        <button onClick={() => download('renewaldeck-brief.md', negotiationBrief(contracts, today))}>Negotiation brief (.md)</button>
        <button onClick={() => download('renewaldeck-backup.json', exportBackup(contracts), 'application/json')}>Backup</button>
        <button onClick={() => restoreRef.current?.click()}>Restore backup…</button>
        <input ref={restoreRef} type="file" accept=".json" hidden onChange={e => e.target.files?.[0] && onRestore(e.target.files[0])} />
        <button onClick={() => { if (confirm('Reload SAMPLE contracts? Real contracts will be replaced.')) setContracts(sampleContracts(today)); }}>Reload SAMPLE</button>
        <button className="danger" onClick={() => { if (confirm('Delete ALL contracts?')) setContracts([]); }}>Clear all</button>
      </div>
      <p className="dim">Import accepts vendor/counterparty, end/renewal date, notice period (“60”, “60 days”, “2 months”), auto-renew, annual value, uplift cap, owner, status aliases. Preview shows skipped rows with reasons before anything is saved; re-importing the same file dedupes.</p>
      {preview && <div className="preview"><h3>Import preview</h3>
        <p>{preview.contracts.length} of {preview.totalRows} rows ready · {preview.skipped.length} skipped</p>
        {preview.skipped.map((s, i) => <p key={i} className="dim">Row {s.row}: {s.reason}</p>)}
        {preview.warnings.map((w, i) => <p key={i} className="dim">{w}</p>)}
        <ul>{preview.contracts.slice(0, 8).map(c => <li key={c.id}>{c.counterparty} — ends {c.endDate ?? 'unknown'}, decision {decisionDeadline(c) ?? 'unknown'}</li>)}</ul>
        <div className="actions"><button onClick={commitImport}>Commit import</button><button onClick={() => setPreview(null)}>Cancel</button></div></div>}
    </section>
    <section className="panel">
      <div className="row-between"><h2>Deck ({visible.length})</h2>
        <div className="actions"><input aria-label="Search" placeholder="Search…" value={search} onChange={e => setSearch(e.target.value)} />
          <select aria-label="Filter by state" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">all states</option>{Object.keys(stateLabel).map(s => <option key={s} value={s}>{stateLabel[s]}</option>)}</select></div></div>
      {visible.length === 0 && <p className="dim">No contracts match. Add one above or import a CSV — unknown notice periods stay unknown, never “safe”.</p>}
      <div className="deck">{visible.map((c, i) => {
        const st = contractState(c, today), dl = decisionDeadline(c), up = upliftCheck(c);
        const left = dl ? diffDays(dl, today) : null;
        return <article key={c.id} className={`card st-${st}`} style={{ transform: `rotate(${(i % 3) - 1}deg)` }}>
          <div className="card-top"><b>{c.counterparty}</b>{c.sample && <span className="badge sample">SAMPLE</span>}<span className={`badge ${st}`}>{stateLabel[st]}</span></div>
          <p className="dim">{c.type} · owner {c.owner || 'unknown'} · {c.source} · checked {c.checkedAt.slice(0, 10)}</p>
          <p className="deadline">{dl ? <>Decide by <b>{dl}</b> <span>({left! < 0 ? `${-left!}d ago` : left === 0 ? 'today' : `in ${left}d`})</span></> : 'Decision deadline unknown'}</p>
          <p>Ends {c.endDate ?? 'unknown'} · notice {c.noticeDays ?? 'unknown'}d · auto-renew {c.autoRenew == null ? 'unknown' : c.autoRenew ? `yes, ${c.autoRenewTermMonths ?? 'unknown'} mo` : 'no'}</p>
          <p>{fmtMoney(c.annualValue, c.currency)}/yr · uplift {up.verdict}{up.pct != null ? ` (${up.pct.toFixed(1)}% vs cap ${c.upliftCapPct}%)` : ''}</p>
          {c.notes && <p className="dim">{c.notes}</p>}
          {c.link && <p><a href={c.link} target="_blank" rel="noreferrer">Document</a></p>}
          <div className="actions"><button onClick={() => edit(c)}>Edit</button>
            <button className="danger" onClick={() => { if (confirm(`Delete ${c.counterparty}?`)) setContracts(cs => cs.filter(x => x.id !== c.id)); }}>Delete</button></div>
        </article>; })}
      </div></section>
    <footer className="dim">Local-first, no login, zero AI calls. Unknown notice/end/uplift stays unknown — never safe, ok, or 0. Terminated and notice-given contracts never alert and never count in exposure.</footer>
  </main>;
}
