import { useEffect, useMemo, useState } from 'react';
import { SecretMeta, Policies, DEFAULT_POLICIES, AuditEvent, assess, findings, calendar, rotationChecklist, importInventory, auditCsv, sampleData, validateMeta, safeUrl, iso } from './lib';

const LS = 'rotatewise-v1';
type Tab = 'dial' | 'inventory' | 'calendar' | 'policies' | 'data';
const blank = (): SecretMeta => ({ id: `s-${Date.now()}`, name: '', system: '', owner: '', environment: 'prod', kind: 'api-key', createdAt: iso(new Date()), lastRotatedAt: '', policyDaysOverride: null, dependents: [], criticality: 'medium', exception: null, evidenceUrl: '', notes: '' });

export default function App() {
  const [tab, setTab] = useState<Tab>('dial');
  const [items, setItems] = useState<SecretMeta[]>(() => { try { return JSON.parse(localStorage.getItem(LS) || 'null')?.items ?? sampleData(); } catch { return sampleData(); } });
  const [policies, setPolicies] = useState<Policies>(() => { try { return { ...DEFAULT_POLICIES, ...JSON.parse(localStorage.getItem(LS) || 'null')?.policies }; } catch { return DEFAULT_POLICIES; } });
  const [audit, setAudit] = useState<AuditEvent[]>(() => { try { return JSON.parse(localStorage.getItem(LS) || 'null')?.audit ?? []; } catch { return []; } });
  const [form, setForm] = useState<SecretMeta>(blank());
  const [deps, setDeps] = useState('');
  const [msg, setMsg] = useState('');
  const [importText, setImportText] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const today = useMemo(() => new Date(), []);
  useEffect(() => { localStorage.setItem(LS, JSON.stringify({ items, policies, audit })); }, [items, policies, audit]);

  const assessed = items.map(s => assess(s, policies, today));
  const overdue = assessed.filter(a => a.status === 'overdue');
  const dueSoon = assessed.filter(a => a.status === 'due-soon');
  const okCount = assessed.filter(a => a.status === 'ok' || a.status === 'exception').length;
  const health = items.length ? Math.round(100 * okCount / items.length) : 100;
  const finds = findings(items, policies, today);
  const cal = calendar(items, policies, today);
  const log = (action: string, secretName: string, detail: string) =>
    setAudit(a => [{ at: new Date().toISOString(), action, secretName, detail }, ...a].slice(0, 500));

  const add = () => {
    const s = { ...form, dependents: deps.split(/[;,]/).map(x => x.trim()).filter(Boolean) };
    const errs = validateMeta(s);
    if (errs.length) { setMsg(errs.join(' ')); return; }
    setItems([s, ...items]); log('added', s.name, `${s.environment} ${s.kind} in ${s.system || '—'}`);
    setForm(blank()); setDeps(''); setMsg(`Added “${s.name}” (metadata only).`); setTab('inventory');
  };
  const rotate = (s: SecretMeta) => {
    setItems(items.map(x => x.id === s.id ? { ...x, lastRotatedAt: iso(new Date()), exception: null } : x));
    log('rotated', s.name, 'Marked rotated today; old credential must be revoked.');
    setMsg(`“${s.name}” marked rotated today. Remember: revoke the old credential — that is what finishes a rotation.`);
  };
  const grantException = (s: SecretMeta) => {
    const reason = prompt('Exception reason (required):') || '';
    const approvedBy = prompt('Approved by (required):') || '';
    const expiresAt = prompt('Exception expires (YYYY-MM-DD):') || '';
    const next = { ...s, exception: { reason, approvedBy, expiresAt } };
    const errs = validateMeta(next);
    if (errs.length) { setMsg(errs.join(' ')); return; }
    setItems(items.map(x => x.id === s.id ? next : x));
    log('exception-granted', s.name, `Until ${expiresAt}, approved by ${approvedBy}: ${reason}`);
    setMsg(`Exception recorded for “${s.name}” until ${expiresAt}. It expires on its own — then the overdue finding returns.`);
  };
  const doImport = () => {
    const r = importInventory(importText);
    if (r.items.length) { setItems([...r.items, ...items]); log('imported', `${r.items.length} secret(s)`, 'CSV/JSON metadata import'); }
    setMsg([r.items.length ? `Imported ${r.items.length} secret(s).` : '', ...r.errors].filter(Boolean).join(' '));
  };
  const download = (name: string, text: string, type = 'text/csv') => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
    URL.revokeObjectURL(a.href);
  };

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

      {tab === 'dial' && <>
        <section className="cards">
          <div className="card gauge"><div className="ring" style={{ background: `conic-gradient(#c9a227 ${health * 3.6}deg, #2a2517 0deg)` }}><b>{health}%</b></div><span>within policy</span></div>
          <div className="card"><b className="bad">{overdue.length}</b><span>overdue rotations</span></div>
          <div className="card"><b className="warn">{dueSoon.length}</b><span>due within {policies.dueSoonDays}d</span></div>
          <div className="card"><b>{items.length}</b><span>secrets tracked (metadata)</span></div>
        </section>
        <section className="panel">
          <h2>Fix first — findings in order</h2>
          {finds.length === 0 && <p className="muted">Nothing overdue, nothing due soon. Every tracked secret is inside its policy.</p>}
          {finds.map((f, i) => <div key={i} className={`finding ${f.severity.toLowerCase()}`}>
            <strong>{f.severity}</strong><div><b>{f.title}</b><p>{f.detail}</p></div></div>)}
        </section>
      </>}

      {tab === 'inventory' && <>
        <section className="panel">
          <h2>Add secret metadata</h2>
          <p className="muted">Label, system, owner, dates. If you paste an actual key or password anywhere, RotateWise refuses it.</p>
          <div className="grid">
            <label>Name<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Payments API key" /></label>
            <label>System<input value={form.system} onChange={e => setForm({ ...form, system: e.target.value })} placeholder="Stripe / AWS / PostgreSQL" /></label>
            <label>Owner<input value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} placeholder="platform-team" /></label>
            <label>Environment<select value={form.environment} onChange={e => setForm({ ...form, environment: e.target.value as SecretMeta['environment'] })}>
              <option value="prod">prod</option><option value="staging">staging</option><option value="dev">dev</option></select></label>
            <label>Kind<select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as SecretMeta['kind'] })}>
              {['api-key', 'api-token', 'password', 'certificate', 'ssh-key', 'database', 'other'].map(k => <option key={k}>{k}</option>)}</select></label>
            <label>Criticality<select value={form.criticality} onChange={e => setForm({ ...form, criticality: e.target.value as SecretMeta['criticality'] })}>
              {['critical', 'high', 'medium', 'low'].map(k => <option key={k}>{k}</option>)}</select></label>
            <label>Created<input type="date" value={form.createdAt} onChange={e => setForm({ ...form, createdAt: e.target.value })} /></label>
            <label>Last rotated (blank = never)<input type="date" value={form.lastRotatedAt} onChange={e => setForm({ ...form, lastRotatedAt: e.target.value })} /></label>
            <label>Policy override days (optional)<input type="number" min="1" value={form.policyDaysOverride ?? ''} onChange={e => setForm({ ...form, policyDaysOverride: e.target.value ? +e.target.value : null })} /></label>
            <label>Blast radius — dependents<input value={deps} onChange={e => setDeps(e.target.value)} placeholder="checkout-api; billing-worker" /></label>
            <label>Evidence link (http/https)<input value={form.evidenceUrl} onChange={e => setForm({ ...form, evidenceUrl: e.target.value })} placeholder="https://…" /></label>
          </div>
          <button className="primary" onClick={add}>Add to inventory</button>
        </section>
        <section className="panel">
          <h2>Inventory</h2>
          {assessed.slice().sort((a, b) => (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999)).map(a => {
            const s = a.secret; const url = s.evidenceUrl ? safeUrl(s.evidenceUrl) : null;
            return <div key={s.id} className="row">
              <span className={`chip ${a.status}`}>{a.status === 'unknown' ? 'unknown age' : a.status}</span>
              <div className="grow">
                <b>{s.name}</b>
                <p>{s.system} · {s.environment} · {s.kind} · owner {s.owner || '—'} · {a.policySource}
                  {a.dueDate ? ` · due ${a.dueDate} (${a.daysLeft! < 0 ? `${Math.abs(a.daysLeft!)}d overdue` : `${a.daysLeft}d left`})` : ' · due date unknown'}
                  {a.neverRotated ? ' · never rotated' : ''} · blast radius {s.dependents.length} ({s.dependents.join(', ') || 'none recorded'})
                  {s.exception ? ` · exception until ${s.exception.expiresAt} (${s.exception.approvedBy})` : ''}
                  {url && <> · <a href={url} target="_blank" rel="noreferrer">evidence</a></>}</p>
                {openId === s.id && <ol className="checklist">{rotationChecklist(s).map((c, i) => <li key={i}>{c}</li>)}</ol>}
              </div>
              <div className="actions">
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
        <h2>Rotation calendar — next 90 days (overdue included)</h2>
        {cal.length === 0 && <p className="muted">Nothing due in the next 90 days.</p>}
        {cal.map(a => <div key={a.secret.id} className="row">
          <span className={`chip ${a.status}`}>{a.dueDate}</span>
          <div className="grow"><b>{a.secret.name}</b>
            <p>{a.daysLeft! < 0 ? `${Math.abs(a.daysLeft!)}d overdue` : `in ${a.daysLeft}d`} · owner {a.secret.owner || '—'} · dependents: {a.secret.dependents.join(', ') || 'none recorded'}</p></div>
        </div>)}
      </section>}

      {tab === 'policies' && <section className="panel">
        <h2>Policy engine</h2>
        <p className="muted">Effective policy = per-secret override, else the stricter of environment policy and kind cap. Exceptions need reason + approver + expiry, and expire on their own.</p>
        <div className="grid">
          {([['prod', 'Prod days'], ['staging', 'Staging days'], ['dev', 'Dev days'], ['apiTokenCap', 'API-token cap days'], ['passwordCap', 'Password cap days'], ['dueSoonDays', 'Due-soon window days']] as [keyof Policies, string][]).map(([k, label]) =>
            <label key={k}>{label}<input type="number" min="1" value={policies[k]}
              onChange={e => setPolicies({ ...policies, [k]: Math.max(1, +e.target.value || 1) })} /></label>)}
        </div>
        <button onClick={() => setPolicies(DEFAULT_POLICIES)}>Reset defaults (prod 90 · staging 180 · dev 365)</button>
      </section>}

      {tab === 'data' && <>
        <section className="panel">
          <h2>Import inventory (CSV or JSON)</h2>
          <p className="muted">Columns: name, system, owner, environment, kind, created_at, last_rotated_at, policy_days, dependents (; separated), exception_expires_at, exception_approved_by, exception_reason, evidence_url.
            A column containing actual secret values is refused, row by row.</p>
          <textarea rows={7} value={importText} onChange={e => setImportText(e.target.value)}
            placeholder={'name,system,owner,environment,kind,created_at,last_rotated_at,dependents\nPayments API key,Stripe,platform,prod,api-key,2025-01-01,2026-08-01,checkout-api;billing'} />
          <button className="primary" onClick={doImport}>Import</button>
        </section>
        <section className="panel">
          <h2>Export & audit</h2>
          <div className="actions">
            <button onClick={() => download('rotatewise-audit.csv', auditCsv(items, policies, today))}>Audit CSV</button>
            <button onClick={() => download('rotatewise-backup.json', JSON.stringify({ items, policies, audit }, null, 2), 'application/json')}>JSON backup</button>
            <button onClick={() => { setItems(sampleData()); log('reset', 'sample data', 'Restored SAMPLE inventory'); }}>Reset SAMPLE data</button>
          </div>
          {audit.slice(0, 30).map((e, i) => <div key={i} className="row"><span className="chip ok">{e.action}</span>
            <div className="grow"><b>{e.secretName}</b><p>{e.at.slice(0, 10)} · {e.detail}</p></div></div>)}
          {audit.length === 0 && <p className="muted">No actions logged yet — rotations, exceptions and imports will appear here.</p>}
        </section>
      </>}

      <footer>RotateWise v0.1.0 · local-first, no login · metadata only — secret values are refused, never stored · tracks rotation, does not rotate anything · Backend: Python FastAPI + PostgreSQL in server/</footer>
    </div>
  );
}
