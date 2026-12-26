import { useEffect, useState } from 'react';
import { CONTROLS, Control, Status, sample, blank, score, gaps, grade, counts, categoryScores, isOverdue, parseImport, toCsv, validDomain, emailVerdict, resolveDmarc, DnsAnswer } from './lib';

const KEY = 'shieldscore-v1';
const STATUSES: Status[] = ['yes', 'partial', 'no', 'unknown'];

/** Merge stored rows onto the current control list so a stale/corrupt
 *  save can never crash the app or drop a control. */
function loadControls(): Control[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!Array.isArray(raw) || !raw.length) return sample();
    return CONTROLS.map(base => {
      const saved = raw.find((r: any) => r?.id === base.id);
      if (!saved) return { ...base, status: 'unknown' as Status, evidence: '', owner: '', due: '', source: 'manual' };
      return {
        ...base,
        status: STATUSES.includes(saved.status) ? saved.status : 'unknown',
        evidence: String(saved.evidence ?? ''), owner: String(saved.owner ?? ''),
        due: /^\d{4}-\d{2}-\d{2}$/.test(saved.due ?? '') ? saved.due : '',
        source: String(saved.source ?? 'manual'),
      };
    });
  } catch { return sample(); }
}
function loadSnaps(): { date: string; score: number }[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY + '-snap') || '[]');
    return Array.isArray(raw) ? raw.filter((x: any) => /^\d{4}-\d{2}-\d{2}$/.test(x?.date ?? '') && Number.isFinite(x?.score)) : [];
  } catch { return []; }
}

async function doh(name: string): Promise<DnsAnswer> {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`, { headers: { accept: 'application/dns-json' } });
  if (!r.ok) throw new Error(`DNS-over-HTTPS HTTP ${r.status}`);
  const j = await r.json();
  if (j.TC) return { status: -1, txt: [] }; // truncated answer: unknown, not missing
  return { status: typeof j.Status === 'number' ? j.Status : -1, txt: (j.Answer || []).filter((a: any) => a.type === 16).map((a: any) => String(a.data)) };
}

export default function App() {
  const [cs, setCs] = useState<Control[]>(loadControls);
  const [snaps, setSnaps] = useState(loadSnaps);
  const [tab, setTab] = useState('Overview');
  const [domain, setDomain] = useState('');
  const [msg, setMsg] = useState('');
  const [checking, setChecking] = useState(false);
  const [filter, setFilter] = useState<'all' | Status>('all');
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(cs)); }, [cs]);
  useEffect(() => { localStorage.setItem(KEY + '-snap', JSON.stringify(snaps)); }, [snaps]);

  const s = score(cs), g = gaps(cs), n = counts(cs);
  const isSample = cs.some(c => c.source === 'SAMPLE');
  const allUnknown = n.unknown === cs.length;
  const upd = (id: string, p: Partial<Control>) => setCs(prev => prev.map(c => c.id === id ? { ...c, ...p, source: 'manual' } : c));

  async function checkEmail() {
    const d = validDomain(domain);
    if (!d) { setMsg('Enter a valid domain first, e.g. yourcompany.com — nothing was checked.'); return; }
    setChecking(true); setMsg(`Checking DMARC + SPF live for ${d}…`);
    const today = new Date().toISOString().slice(0, 10);
    try {
      const [{ answer: dmarc, inheritedFrom }, spf] = await Promise.all([resolveDmarc(d, doh), doh(d)]);
      const base = emailVerdict(dmarc, spf);
      const v = inheritedFrom ? { ...base, detail: `${base.detail} (DMARC inherited from ${inheritedFrom})` } : base;
      upd('dmarc', { status: v.status, evidence: `${v.detail} (live DNS check ${today})` });
      setMsg(v.status === 'unknown'
        ? `Could not confirm ${d} — marked UNKNOWN, not missing. ${v.detail}`
        : `${d}: ${v.detail}`);
    } catch {
      upd('dmarc', { status: 'unknown', evidence: `Live DNS check for ${d} failed on ${today} — result unknown, not missing` });
      setMsg(`DNS check for ${d} failed (network/DoH) — marked UNKNOWN, not missing. Try again when online.`);
    } finally { setChecking(false); }
  }

  function download(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function snapshot() {
    const today = new Date().toISOString().slice(0, 10);
    setSnaps(prev => [...prev.filter(x => x.date !== today), { date: today, score: s }].sort((a, b) => a.date.localeCompare(b.date)));
    setMsg(`Snapshot recorded for ${today}: ${s}/100 (same-day snapshot is replaced, not duplicated).`);
  }

  return <div className="wrap">
    <header>
      <div className="shield" aria-hidden="true">🛡</div>
      <div><h1>SHIELDSCORE</h1><p>Small-business security posture — score with evidence, fix first what matters.</p></div>
      <nav>{['Overview', 'Controls', 'Plan', 'Data'].map(t =>
        <button key={t} className={tab === t ? 'on' : ''} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}</nav>
    </header>

    {isSample && <div className="banner" role="note">
      <b>SAMPLE DATA</b> — a fictional 42-person firm, every row labelled SAMPLE. Replace it with your own answers before trusting the score.
      <span className="banner-actions">
        <button onClick={() => { setCs(blank()); setMsg('Started fresh: all 10 controls are UNKNOWN (0 pts each) until you assess them.'); }}>Start fresh (all unknown)</button>
      </span>
    </div>}
    {msg && <p className="msg" role="status">{msg}</p>}

    {tab === 'Overview' && <>
      <section className="hero">
        <div className="score">
          <div className="ring" style={{ background: `conic-gradient(#2ee6a8 ${s * 3.6}deg, #23405f 0deg)` }}>
            <div className="ring-in"><b>{s}</b><span>/100</span></div>
          </div>
          <p className="grade">{allUnknown ? 'Not assessed yet' : grade(s)}</p>
          <small>Weighted: yes = full, partial = half, no/unknown = 0. Weights shown per control — no black box.</small>
          <div className="counts">
            <span className="yes">● {n.yes} yes</span><span className="partial">● {n.partial} partial</span>
            <span className="no">● {n.no} no</span><span className="unknown">● {n.unknown} unknown</span>
          </div>
        </div>
        <div>
          <h2>Fix first</h2>
          {allUnknown
            ? <p className="empty">Nothing assessed yet. Open <b>Controls</b> and answer honestly — unknown scores 0 until you check, so the score only rises on evidence.</p>
            : g.length === 0
              ? <p className="empty">All 10 controls are “yes”. Keep the evidence current and re-check after changes.</p>
              : g.slice(0, 4).map(c => <p key={c.id} className="fixrow">
                  <b>{c.name}</b> <span className="lost">−{c.lost} pts</span><br />
                  {c.fix} · {c.owner || 'no owner yet'}{c.due ? ` · due ${c.due}` : ''}{isOverdue(c) && <span className="overdue"> OVERDUE</span>}
                </p>)}
          <h3>By category</h3>
          {categoryScores(cs).map(c => <div key={c.category} className="catbar">
            <span>{c.category}</span>
            <div className="bar"><i style={{ width: `${c.score}%` }} /></div>
            <b>{c.score}</b>
          </div>)}
        </div>
        <div>
          <h2>Trend</h2>
          {snaps.length
            ? <>{snaps.slice(-8).map(x => <div key={x.date} className="catbar"><span>{x.date}</span>
                <div className="bar"><i style={{ width: `${x.score}%` }} /></div><b>{x.score}</b></div>)}
              {snaps.length > 1 && <p className="delta">{snaps[snaps.length - 1].score - snaps[0].score >= 0 ? '+' : ''}{snaps[snaps.length - 1].score - snaps[0].score} since {snaps[0].date}</p>}</>
            : <p className="empty">No snapshots yet. Record one after each review to see the trend.</p>}
          <button onClick={snapshot}>Record snapshot ({s}/100)</button>
        </div>
      </section>
      <section className="card">
        <h2>Live DMARC + SPF check (your domain)</h2>
        <p className="hint">Queries public DNS via Cloudflare DNS-over-HTTPS and updates the Email control. A lookup that fails is marked <b>unknown</b> — never reported as missing.</p>
        <div className="row">
          <input aria-label="Domain to check" placeholder="yourcompany.com" value={domain}
            onChange={e => setDomain(e.target.value)} onKeyDown={e => e.key === 'Enter' && checkEmail()} />
          <button onClick={checkEmail} disabled={checking}>{checking ? 'Checking…' : 'Check DMARC + SPF live'}</button>
        </div>
      </section>
    </>}

    {tab === 'Controls' && <>
      <div className="row filters" role="group" aria-label="Filter controls by status">
        {(['all', ...STATUSES] as const).map(f =>
          <button key={f} className={filter === f ? 'on' : ''} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f === 'all' ? `All (${cs.length})` : `${f} (${n[f]})`}</button>)}
      </div>
      <section className="grid">
        {cs.filter(c => filter === 'all' || c.status === filter).map(c =>
          <article key={c.id} className="card">
            <span className={'stamp ' + c.status}>{c.status.toUpperCase()}</span>
            <h3>{c.name}</h3>
            <p className="meta">{c.category} · weight {c.weight} pts{c.source === 'SAMPLE' ? ' · SAMPLE' : ` · ${c.source}`}
              {isOverdue(c) && <span className="overdue"> · OVERDUE</span>}</p>
            <label>Status
              <select value={c.status} onChange={e => upd(c.id, { status: e.target.value as Status })}>
                {STATUSES.map(x => <option key={x} value={x}>{x}</option>)}
              </select></label>
            <label>Evidence
              <input placeholder="What proves it? e.g. MFA enforced 42/42 mailboxes" value={c.evidence}
                onChange={e => upd(c.id, { evidence: e.target.value })} /></label>
            <div className="row">
              <label>Owner<input placeholder="Owner" value={c.owner} onChange={e => upd(c.id, { owner: e.target.value })} /></label>
              <label>Due<input type="date" value={c.due} onChange={e => upd(c.id, { due: e.target.value })} /></label>
            </div>
            <p className="fix">Fix: {c.fix}</p>
          </article>)}
        {cs.every(c => filter !== 'all' && c.status !== filter) &&
          <p className="empty">No controls with status “{filter}”.</p>}
      </section>
    </>}

    {tab === 'Plan' && <section className="card print">
      <h2>Board report — posture {s}/100 ({allUnknown ? 'not assessed' : grade(s)})</h2>
      <p>Generated {new Date().toISOString().slice(0, 10)}{isSample ? ' from SAMPLE data' : ''}. Self-assessed with evidence notes; not a certification or audit.
        {' '}{n.yes} yes · {n.partial} partial · {n.no} no · {n.unknown} unknown.</p>
      {g.length === 0
        ? <p className="empty">No gaps — all 10 controls are “yes”.</p>
        : <div className="tablewrap"><table>
            <thead><tr><th>Gap</th><th>Status</th><th>Lost</th><th>Fix</th><th>Owner</th><th>Due</th></tr></thead>
            <tbody>{g.map(c => <tr key={c.id}>
              <td>{c.name}</td><td className={c.status}>{c.status}</td><td>{c.lost}</td>
              <td>{c.fix}</td><td>{c.owner || '—'}</td>
              <td>{c.due || '—'}{isOverdue(c) && <span className="overdue"> OVERDUE</span>}</td>
            </tr>)}</tbody></table></div>}
      <button onClick={() => window.print()}>Print board report</button>
    </section>}

    {tab === 'Data' && <section className="card">
      <h2>Evidence import / export</h2>
      <p>Import a CSV/JSON export — rows are matched by control <code>id</code> (mfa, backup, patch, edr, dmarc, passwords, training, access, encryption, incident) or exact control name, and applied immediately; the match count is reported. Unrecognised status wording is left unchanged, never guessed.</p>
      <input type="file" accept=".csv,.json,text/csv,application/json" aria-label="Import evidence file"
        onChange={async e => {
          const f = e.target.files?.[0]; if (!f) return;
          const r = parseImport(await f.text(), cs);
          setCs(r.updated);
          setMsg(r.matched ? `Imported ${f.name}: ${r.matched} of ${cs.length} controls matched and updated.`
            : `Imported ${f.name}: 0 controls matched — check the id column. Nothing changed.`);
          e.target.value = '';
        }} />
      <div className="row">
        <button onClick={() => download('shieldscore.csv', toCsv(cs), 'text/csv')}>Export CSV</button>
        <button onClick={() => download('shieldscore-backup.json', JSON.stringify({ app: 'ShieldScore', exported: new Date().toISOString(), cs, snaps }, null, 2), 'application/json')}>JSON backup</button>
        <button onClick={() => { setCs(sample()); setMsg('Sample data loaded — every row labelled SAMPLE, due dates relative to today.'); }}>Load sample</button>
        <button onClick={() => { setCs(blank()); setSnaps([]); setMsg('Cleared: all controls unknown, snapshots removed.'); }}>Clear all (start fresh)</button>
      </div>
      <p className="hint">CSV export is formula-neutralised. Everything stays on this device (local storage) unless you export it.</p>
    </section>}

    <footer>Local-first. Score is a transparent self-assessment aid, not compliance certification. Optional backend: Python FastAPI + PostgreSQL in <code>server/</code>.</footer>
  </div>;
}
