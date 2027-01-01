import { useEffect, useMemo, useState } from 'react';
import { SecretMeta, Policies, DEFAULT_POLICIES, AuditEvent, VERSION, assess, findings, calendar,
  rotationChecklist, importInventory, auditCsv, sampleData, validateMeta, safeUrl, iso, localDay,
  realItems, sampleItems, clearSamples, mergeImport, exportBackup, parseBackup, normalizeStored } from './lib';

const LS = 'rotatewise-v1';
type Tab = 'dial' | 'inventory' | 'calendar' | 'policies' | 'data';
const blank = (): SecretMeta => ({ id: `s-${Date.now()}`, name: '', system: '', owner: '', environment: 'prod', kind: 'api-key', createdAt: iso(localDay(new Date())), lastRotatedAt: '', policyDaysOverride: null, dependents: [], criticality: 'medium', exception: null, evidenceUrl: '', notes: '', source: 'manual', importedAt: iso(localDay(new Date())), rotationEnabled: null });
const load = () => { try { return JSON.parse(localStorage.getItem(LS) || 'null'); } catch { return null; } };

export default function App() {
  const [tab, setTab] = useState<Tab>('dial');
  const [items, setItems] = useState<SecretMeta[]>(() => {
    const stored = load()?.items;
    if (Array.isArray(stored)) return stored.map(normalizeStored).filter(Boolean) as SecretMeta[];
    return sampleData();
  });
  const [policies, setPolicies] = useState<Policies>(() => ({ ...DEFAULT_POLICIES, ...load()?.policies }));
  const [audit, setAudit] = useState<AuditEvent[]>(() => load()?.audit ?? []);
  const [form, setForm] = useState<SecretMeta>(blank());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deps, setDeps] = useState('');
  const [msg, setMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const today = useMemo(() => new Date(), []);
  useEffect(() => { localStorage.setItem(LS, JSON.stringify({ items, policies, audit })); }, [items, policies, audit]);

  const real = realItems(items);
  const samples = sampleItems(items);
  const assessedReal = real.map(s => assess(s, policies, today));
  const overdue = assessedReal.filter(a => a.status === 'overdue');
  const dueSoon = assessedReal.filter(a => a.status === 'due-soon');
  const unclassified = assessedReal.filter(a => a.status === 'needs-classification');
  const okCount = assessedReal.filter(a => a.status === 'ok' || a.status === 'exception').length;
  const health = real.length ? Math.round(100 * okCount / real.length) : null;
  const finds = findings(items, policies, today);
  const sampleFinds = real.length === 0 && samples.length ? findings(items, policies, today, { includeSample: true }) : [];
  const cal = calendar(items, policies, today);
  const assessedAll = items.map(s => assess(s, policies, today));
  const log = (action: string, secretName: string, detail: string) =>
    setAudit(a => [{ at: new Date().toISOString(), action, secretName, detail }, ...a].slice(0, 500));

  const startEdit = (s: SecretMeta) => {
    setForm({ ...s }); setDeps(s.dependents.join('; ')); setEditingId(s.id); setTab('inventory');
    setMsg(`Editing “${s.name}”${s.sample ? ' — saving converts it to a real record and clears the remaining SAMPLE rows' : ''}.`);
  };
  const cancelEdit = () => { setEditingId(null); setForm(blank()); setDeps(''); setMsg(''); };
  const save = () => {
    const s: SecretMeta = { ...form, dependents: deps.split(/[;,]/).map(x => x.trim()).filter(Boolean) };
    const errs = validateMeta(s);
    if (errs.length) { setMsg(errs.join(' ')); return; }
    if (editingId) {
      const wasSample = items.find(x => x.id === editingId)?.sample;
      const saved: SecretMeta = { ...s, sample: undefined, source: wasSample ? 'manual (edited from sample)' : s.source };
      let next = items.map(x => x.id === editingId ? saved : x);
      let purged = 0;
      if (wasSample) { purged = sampleItems(next).length; next = clearSamples(next); }
      setItems(next); log('edited', saved.name, `${saved.environment} ${saved.kind} in ${saved.system || '—'}`);
      setMsg(`Saved “${saved.name}”.${purged ? ` Cleared ${purged} SAMPLE row(s).` : ''}`);
    } else {
      const r = mergeImport(items, [{ ...s, source: 'manual' }]);
      setItems(r.items);
      log(r.added ? 'added' : 'updated', s.name, `${s.environment} ${s.kind} in ${s.system || '—'}`);
      setMsg(`${r.added ? 'Added' : 'Updated existing'} “${s.name}” (metadata only).${r.purgedSamples ? ` Cleared ${r.purgedSamples} SAMPLE row(s) — your real inventory starts now.` : ''}`);
    }
    setEditingId(null); setForm(blank()); setDeps(''); setTab('inventory');
  };
  const rotate = (s: SecretMeta) => {
    setItems(items.map(x => x.id === s.id ? { ...x, lastRotatedAt: iso(localDay(new Date())), exception: null } : x));
    log('rotated', s.name, 'Marked rotated today; old credential must be revoked.');
    setMsg(`“${s.name}” marked rotated today. Remember: revoke the old credential — that is what finishes a rotation.`);
  };
  const grantException = (s: SecretMeta) => {
    const reason = prompt('Exception reason (required):') || '';
    const approvedBy = prompt('Approved by (required):') || '';
    const expiresAt = prompt('Exception expires (YYYY-MM-DD, local date — honored through that day):') || '';
    const next = { ...s, exception: { reason, approvedBy, expiresAt } };
    const errs = validateMeta(next);
    if (errs.length) { setMsg(errs.join(' ')); return; }
    setItems(items.map(x => x.id === s.id ? next : x));
    log('exception-granted', s.name, `Until ${expiresAt} (local date), approved by ${approvedBy}: ${reason}`);
    setMsg(`Exception recorded for “${s.name}” through ${expiresAt} local date. It expires on its own — then the overdue finding returns.`);
  };
  const doImport = () => {
    const backup = parseBackup(importText);
    if (backup) {
      const r = mergeImport(items, backup.items);
      setItems(r.items);
      if (backup.policies) setPolicies(backup.policies);
      if (backup.audit.length) setAudit(a => [...backup.audit, ...a].slice(0, 500));
      log('backup-restored', `${backup.items.length} secret(s)`, `added ${r.added}, updated ${r.updated}`);
      setMsg([`Backup restored: ${r.added} added, ${r.updated} updated (no duplicates)${backup.policies ? ', policies restored' : ''}.`,
        r.purgedSamples ? `Cleared ${r.purgedSamples} SAMPLE row(s).` : '',
        backup.strippedSecretFields ? `Stripped ${backup.strippedSecretFields} secret-value field(s) — never stored.` : '',
        ...backup.errors].filter(Boolean).join(' '));
      return;
    }
    const r = importInventory(importText);
    if (r.items.length) {
      const m = mergeImport(items, r.items);
      setItems(m.items);
      log('imported', `${r.items.length} secret(s)`, `${r.format}: added ${m.added}, updated ${m.updated}`);
      setMsg([`Imported (${r.format}): ${m.added} added, ${m.updated} updated in place — re-importing never duplicates.`,
        m.purgedSamples ? `Cleared ${m.purgedSamples} SAMPLE row(s).` : '',
        ...r.notices, ...r.errors].filter(Boolean).join(' '));
    } else {
      setMsg([...r.notices, ...r.errors].filter(Boolean).join(' ') || 'Nothing imported.');
    }
  };
  const download = (name: string, text: string, type = 'text/csv') => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    URL.revokeObjectURL(a.href);
  };
  const doClearSamples = () => {
    if (!samples.length) return;
    setItems(clearSamples(items));
    log('sample-cleared', `${samples.length} SAMPLE row(s)`, 'Real inventory untouched');
    setMsg(`Cleared ${samples.length} SAMPLE row(s). Your ${real.length} real record(s) were not touched.`);
  };
  const doResetAll = () => {
    if (!confirm(`Reset EVERYTHING? This deletes ${real.length} real record(s), ${samples.length} SAMPLE row(s), policies and the audit log. This cannot be undone — export a JSON backup first if unsure.`)) return;
    setItems([]); setPolicies(DEFAULT_POLICIES);
    setAudit([{ at: new Date().toISOString(), action: 'reset-all', secretName: 'inventory', detail: `Deleted ${real.length} real + ${samples.length} sample record(s)` }]);
    cancelEdit();
    setMsg('Everything reset. Inventory is empty — add a secret or import to start.');
  };

  const statusLabel = (a: ReturnType<typeof assess>) =>
    a.status === 'needs-classification' ? 'needs classification'
    : a.invalidDate ? 'invalid date'
    : a.status === 'unknown' ? 'unknown age' : a.status;

  return (
    <div className="app">
      <header>
        <div className="dial-logo" aria-hidden="true"><span /></div>
        <div>
          <h1>ROTATEWISE</h1>
          <p>Which keys are old, who owns them, what's overdue to change? Metadata only — never the secret itself.</p>
        </div>
        <nav>
          {(['dial', 'inventory', 'calendar', 'policies', 'data'] as Tab[]).map(t =>
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'dial' ? 'Dial' : t[0].toUpperCase() + t.slice(1)}</button>)}
        </nav>
      </header>
      {msg && <div className="msg" role="status">{msg}<button onClick={() => setMsg('')}>×</button></div>}
      {samples.length > 0 && <div className="banner" role="note">
        <b>SAMPLE demo data</b> — {samples.length} sample row(s) shown for demonstration only.
        They are <b>excluded from totals, the calendar, findings and exports</b>, and are cleared
        automatically when you add or import your first real secret.
        <button onClick={doClearSamples}>Clear sample data</button>
      </div>}

      {tab === 'dial' && <>
        <section className="cards">
          <div className="card gauge"><div className="ring" style={{ background: `conic-gradient(#c9a227 ${(health ?? 0) * 3.6}deg, #2a2517 0deg)` }}><b>{health === null ? '—' : `${health}%`}</b></div><span>within policy (real inventory)</span></div>
          <div className="card"><b className="bad">{overdue.length}</b><span>overdue rotations</span></div>
          <div className="card"><b className="warn">{dueSoon.length}</b><span>due within {policies.dueSoonDays}d</span></div>
          <div className="card"><b className={unclassified.length ? 'warn' : ''}>{unclassified.length}</b><span>needs classification (env unknown)</span></div>
          <div className="card"><b>{real.length}</b><span>real secrets tracked (metadata){samples.length ? ` · +${samples.length} SAMPLE excluded` : ''}</span></div>
        </section>
        <section className="panel">
          <h2>Fix first — findings in order</h2>
          {real.length === 0 && <p className="muted">No real inventory yet — totals above are zero, not sample numbers. Add a secret or import (CSV/JSON, IAM credential report, AWS Secrets Manager list-secrets, Azure Key Vault list) to begin.</p>}
          {real.length > 0 && finds.length === 0 && <p className="muted">Nothing overdue, nothing due soon. Every tracked secret is inside its policy.</p>}
          {finds.map((f, i) => <div key={i} className={`finding ${f.severity.toLowerCase()}`}>
            <strong>{f.severity}</strong><div><b>{f.title}</b><p>{f.detail}</p></div></div>)}
          {sampleFinds.length > 0 && <>
            <h3 className="muted">Sample findings (demo only — not counted above)</h3>
            {sampleFinds.map((f, i) => <div key={i} className={`finding ${f.severity.toLowerCase()}`}>
              <strong>{f.severity}</strong><div><b>{f.title}</b><p>{f.detail}</p></div></div>)}
          </>}
        </section>
      </>}

      {tab === 'inventory' && <>
        <section className="panel">
          <h2>{editingId ? `Edit secret metadata — ${form.name || '…'}` : 'Add secret metadata'}</h2>
          <p className="muted">Label, system, owner, dates. If you paste an actual key or password anywhere, RotateWise refuses it.
            Environment “unknown” is allowed but flagged needs-classification — it never gets the lax dev policy.</p>
          <div className="grid">
            <label>Name<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Payments API key" /></label>
            <label>System<input value={form.system} onChange={e => setForm({ ...form, system: e.target.value })} placeholder="Stripe / AWS / PostgreSQL" /></label>
            <label>Owner<input value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} placeholder="platform-team" /></label>
            <label>Environment<select value={form.environment} onChange={e => setForm({ ...form, environment: e.target.value as SecretMeta['environment'] })}>
              <option value="prod">prod</option><option value="staging">staging</option><option value="dev">dev</option>
              <option value="unknown">unknown (needs classification)</option></select></label>
            <label>Kind<select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as SecretMeta['kind'] })}>
              {['api-key', 'api-token', 'password', 'certificate', 'ssh-key', 'database', 'other'].map(k => <option key={k}>{k}</option>)}</select></label>
            <label>Criticality<select value={form.criticality} onChange={e => setForm({ ...form, criticality: e.target.value as SecretMeta['criticality'] })}>
              {['critical', 'high', 'medium', 'low'].map(k => <option key={k}>{k}</option>)}</select></label>
            <label>Created<input type="date" value={form.createdAt} onChange={e => setForm({ ...form, createdAt: e.target.value })} /></label>
            <label>Last rotated (blank = never)<input type="date" value={form.lastRotatedAt} onChange={e => setForm({ ...form, lastRotatedAt: e.target.value })} /></label>
            <label>Policy override days (optional)<input type="number" min="1" value={form.policyDaysOverride ?? ''} onChange={e => setForm({ ...form, policyDaysOverride: e.target.value ? +e.target.value : null })} /></label>
            <label>Blast radius — dependents<input value={deps} onChange={e => setDeps(e.target.value)} placeholder="checkout-api; billing-worker" /></label>
            <label>Evidence link (http/https)<input value={form.evidenceUrl} onChange={e => setForm({ ...form, evidenceUrl: e.target.value })} placeholder="https://…" /></label>
            <label>Notes (metadata only)<input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="Where it lives, ticket link…" /></label>
          </div>
          {editingId && form.exception && <p className="muted">Exception until {form.exception.expiresAt} ({form.exception.approvedBy}: {form.exception.reason}){' '}
            <button onClick={() => setForm({ ...form, exception: null })}>Clear exception</button></p>}
          <div className="actions">
            <button className="primary" onClick={save}>{editingId ? 'Save changes' : 'Add to inventory'}</button>
            {editingId && <button onClick={cancelEdit}>Cancel edit</button>}
          </div>
        </section>
        <section className="panel">
          <h2>Inventory{real.length ? ` — ${real.length} real` : ''}{samples.length ? ` + ${samples.length} SAMPLE (excluded from totals/exports)` : ''}</h2>
          {items.length === 0 && <p className="muted">Empty. Add metadata above, import in Data, or restore the sample demo there.</p>}
          {assessedAll.slice().sort((a, b) => Number(a.secret.sample ?? false) - Number(b.secret.sample ?? false) || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999)).map(a => {
            const s = a.secret; const url = s.evidenceUrl ? safeUrl(s.evidenceUrl) : null;
            return <div key={s.id} className="row">
              <span className={`chip ${a.status}`}>{statusLabel(a)}</span>
              {s.sample && <span className="chip sample">SAMPLE</span>}
              <div className="grow">
                <b>{s.name}</b>
                <p>{s.system} · {s.environment} · {s.kind} · owner {s.owner || '—'} · {a.policySource}
                  {a.invalidDate ? ` · invalid: ${a.invalidDate}` : a.dueDate ? ` · due ${a.dueDate} (${a.daysLeft! < 0 ? `${Math.abs(a.daysLeft!)}d overdue` : `${a.daysLeft}d left`})` : ' · due date unknown'}
                  {a.neverRotated ? ' · never rotated' : ''} · blast radius {s.dependents.length} ({s.dependents.join(', ') || 'none recorded'})
                  {s.rotationEnabled !== null ? ` · auto-rotation ${s.rotationEnabled ? 'on' : 'OFF'}` : ''}
                  {s.exception ? ` · exception through ${s.exception.expiresAt} local (${s.exception.approvedBy})` : ''}
                  {url && <> · <a href={url} target="_blank" rel="noreferrer">evidence</a></>}</p>
                <p className="muted">provenance: {s.source} · recorded {s.importedAt || '—'}{s.notes ? ` · ${s.notes}` : ''}</p>
                {openId === s.id && <ol className="checklist">{rotationChecklist(s).map((c, i) => <li key={i}>{c}</li>)}</ol>}
              </div>
              <div className="actions">
                <button onClick={() => startEdit(s)}>Edit</button>
                <button onClick={() => rotate(s)}>Mark rotated</button>
                <button onClick={() => grantException(s)}>Exception</button>
                <button onClick={() => setOpenId(openId === s.id ? null : s.id)}>Checklist</button>
                <button onClick={() => { if (confirm(`Remove “${s.name}” from inventory?`)) { setItems(items.filter(x => x.id !== s.id)); log('removed', s.name, 'Removed from inventory'); } }}>Remove</button>
              </div>
            </div>;
          })}
        </section>
      </>}

      {tab === 'calendar' && <section className="panel">
        <h2>Rotation calendar — next 90 days (overdue included, real inventory only)</h2>
        {samples.length > 0 && <p className="muted">{samples.length} SAMPLE row(s) are excluded from this calendar.</p>}
        {cal.length === 0 && <p className="muted">Nothing due in the next 90 days{real.length === 0 ? ' — no real inventory yet' : ''}. Unknown-environment records without an override have no due date until classified.</p>}
        {cal.map(a => <div key={a.secret.id} className="row">
          <span className={`chip ${a.status}`}>{a.dueDate}</span>
          <div className="grow"><b>{a.secret.name}</b>
            <p>{a.daysLeft! < 0 ? `${Math.abs(a.daysLeft!)}d overdue` : `in ${a.daysLeft}d`} · {statusLabel(a)} · owner {a.secret.owner || '—'} · dependents: {a.secret.dependents.join(', ') || 'none recorded'}</p></div>
        </div>)}
      </section>}

      {tab === 'policies' && <section className="panel">
        <h2>Policy engine</h2>
        <p className="muted">Effective policy = per-secret override, else the stricter of environment policy and kind cap.
          Unknown environment has <b>no policy</b> until classified — never the lax dev default, never counted as ok.
          Exceptions need reason + approver + expiry (a local date, honored through that day), and expire on their own.</p>
        <div className="grid">
          {([['prod', 'Prod days'], ['staging', 'Staging days'], ['dev', 'Dev days'], ['apiTokenCap', 'API-token cap days'], ['passwordCap', 'Password cap days'], ['dueSoonDays', 'Due-soon window days']] as [keyof Policies, string][]).map(([k, label]) =>
            <label key={k}>{label}<input type="number" min="1" value={policies[k]}
              onChange={e => setPolicies({ ...policies, [k]: Math.max(1, +e.target.value || 1) })} /></label>)}
        </div>
        <button onClick={() => setPolicies(DEFAULT_POLICIES)}>Reset defaults (prod 90 · staging 180 · dev 365)</button>
      </section>}

      {tab === 'data' && <>
        <section className="panel">
          <h2>Import inventory</h2>
          <p className="muted">Paste any of: generic CSV/JSON metadata (name, system, owner, environment, kind, created_at,
            last_rotated_at, policy_days, dependents “;” separated, exception fields, evidence_url) ·
            <b> AWS IAM credential report CSV</b> · <b>AWS Secrets Manager list-secrets JSON</b> ·
            <b> Azure Key Vault secret list JSON</b> · a RotateWise JSON backup (restores items + policies + audit).
            Value-shaped fields (value / password / SecretString / …) are stripped and counted — never stored.
            Missing environment imports as <b>unknown</b> (needs classification), never dev.
            Re-importing updates records in place instead of duplicating; your first real import clears SAMPLE rows.</p>
          <textarea rows={7} value={importText} onChange={e => setImportText(e.target.value)}
            placeholder={'name,system,owner,environment,kind,created_at,last_rotated_at,dependents\nPayments API key,Stripe,platform,prod,api-key,2025-01-01,2026-08-01,checkout-api;billing'} />
          <button className="primary" onClick={doImport}>Import</button>
        </section>
        <section className="panel">
          <h2>Export & audit</h2>
          <p className="muted">Audit CSV contains real inventory only (SAMPLE rows never exported), with provenance.
            JSON backup round-trips dates, dependents, exceptions, policy overrides and provenance; pasting it into Import restores it without duplicates.</p>
          <div className="actions">
            <button onClick={() => download('rotatewise-audit.csv', auditCsv(items, policies, today))}>Audit CSV (real only)</button>
            <button onClick={() => download('rotatewise-backup.json', exportBackup(items, policies, audit), 'application/json')}>JSON backup</button>
            {samples.length > 0 && <button onClick={doClearSamples}>Clear sample data ({samples.length}) — keeps real inventory</button>}
            {items.length === 0 && <button onClick={() => { setItems(sampleData()); log('sample-restored', 'SAMPLE demo', 'Restored SAMPLE inventory into empty app'); }}>Restore SAMPLE demo</button>}
            <button onClick={doResetAll}>Reset everything…</button>
          </div>
          {audit.slice(0, 30).map((e, i) => <div key={i} className="row"><span className="chip ok">{e.action}</span>
            <div className="grow"><b>{e.secretName}</b><p>{e.at.slice(0, 10)} · {e.detail}</p></div></div>)}
          {audit.length === 0 && <p className="muted">No actions logged yet — rotations, exceptions and imports will appear here.</p>}
        </section>
      </>}

      <footer>RotateWise v{VERSION} · local-first, no login · metadata only — secret values are refused/stripped, never stored · tracks rotation, does not rotate anything · Backend: Python FastAPI + PostgreSQL in server/</footer>
    </div>
  );
}
