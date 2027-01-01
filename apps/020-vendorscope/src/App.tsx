import { useEffect, useMemo, useState } from 'react'
import {
  Vendor, Incident, Criticality, score, sample, parseCsv, toCsv, liveCheck, uid, days,
  validateDomain, sanitizeUrl, mergeVendors, clearSamples, makeBackup, parseBackup, normalizeVendor, isDate,
} from './lib'

const KEY = 'vendorscope-v1'
const blankForm = () => ({
  name: '', domain: '', website: '', owner: '', category: 'SaaS', criticality: 'unknown' as Criticality,
  dataAccess: '', contractEnd: '', reviewDue: new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10),
  evidence: [{ type: '', expiry: '' }], subprocessors: '', qtotal: 0, qanswered: 0, qstatus: 'unknown',
})
type Form = ReturnType<typeof blankForm>
const toForm = (v: Vendor): Form => ({
  name: v.name, domain: v.domain, website: v.website || '', owner: v.owner, category: v.category,
  criticality: v.criticality, dataAccess: v.dataAccess, contractEnd: v.contractEnd, reviewDue: v.reviewDue,
  evidence: v.evidence.length ? v.evidence.map((e) => ({ ...e })) : [{ type: '', expiry: '' }],
  subprocessors: v.subprocessors.join('; '), qtotal: v.questionnaire.total, qanswered: v.questionnaire.answered,
  qstatus: v.questionnaire.status || 'unknown',
})

export default function App() {
  const [vs, setVs] = useState<Vendor[]>(() => {
    try {
      if (location.hash === '#samples') return sample()
      const raw = JSON.parse(localStorage.getItem(KEY) || '[]')
      return (Array.isArray(raw) ? raw : []).map(normalizeVendor).filter(Boolean) as Vendor[]
    } catch { return [] }
  })
  const [tab, setTab] = useState('Scope')
  const [msg, setMsg] = useState('')
  const [form, setForm] = useState<Form>(blankForm())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [incident, setIncident] = useState({ vendorId: '', date: new Date().toISOString().slice(0, 10), title: '', severity: 'high', status: 'open', url: '' })
  const [busy, setBusy] = useState('')

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(vs)), [vs])
  const real = vs.filter((v) => !v.sample)
  const ranked = useMemo(() => [...vs].map((v) => ({ v, r: score(v) })).sort((a, b) => a.r.score - b.r.score), [vs])
  const realRanked = ranked.filter((x) => !x.v.sample)
  const avg = realRanked.length ? Math.round(realRanked.reduce((a, x) => a + x.r.score, 0) / realRanked.length) : null
  const overdue = real.filter((v) => isDate(v.reviewDue) && days(v.reviewDue) < 0).length

  async function check(v: Vendor) {
    if (!v.domain) { setMsg(`${v.name}: no valid domain recorded — add one to live-check.`); return }
    setBusy(v.id)
    try {
      const r = await liveCheck(v.domain)
      setVs((xs) => {
        // First real live-check clears SAMPLE vendors; checking a sample keeps it labelled sample.
        const base = v.sample ? xs : clearSamples(xs)
        return base.map((x) => (x.id === v.id ? { ...x, domain: r.domain, dmarc: r.dmarc, spf: r.spf, checkedAt: r.checkedAt, signals: r.signals } : x))
      })
      const s = r.signals
      setMsg(`${r.domain}: DMARC ${r.dmarc} · SPF ${r.spf === null ? 'unknown' : r.spf ? 'present' : 'missing'} · RDAP ${s.rdap.status} · cert ${s.cert.status} · security.txt ${s.securityTxt.status} — unknown never deducts.`)
    } catch (e: any) {
      setMsg('Live check not run: ' + e.message)
    } finally { setBusy('') }
  }
  async function checkAll() { for (const v of [...vs]) await check(v) }

  function save() {
    if (!form.name.trim()) { setMsg('Vendor name is required.'); return }
    const dv = form.domain.trim() ? validateDomain(form.domain) : null
    if (dv && !dv.ok) { setMsg('Domain: ' + dv.error); return }
    if (form.website.trim() && !sanitizeUrl(form.website)) { setMsg('Website must be an http(s) URL — other link types are rejected.'); return }
    const data = {
      name: form.name.trim(), domain: dv ? dv.domain : '', website: sanitizeUrl(form.website),
      category: form.category || 'SaaS', owner: form.owner, criticality: form.criticality,
      dataAccess: form.dataAccess, contractEnd: form.contractEnd, reviewDue: form.reviewDue,
      evidence: form.evidence.filter((e) => e.type.trim() || e.expiry),
      subprocessors: form.subprocessors.split(';').map((s) => s.trim()).filter(Boolean),
      questionnaire: { total: Number(form.qtotal) || 0, answered: Number(form.qanswered) || 0, status: form.qstatus as Vendor['questionnaire']['status'] },
    }
    if (editingId) {
      setVs((xs) => xs.map((x) => (x.id === editingId ? { ...x, ...data, sample: undefined } : x)))
      setMsg(`Saved ${data.name}.`)
    } else {
      const merged = mergeVendors(clearSamples(vs), [normalizeVendor({ id: uid(), ...data, incidents: [] })!])
      setVs(merged.vendors)
      setMsg(merged.updated ? `${data.name} already existed (same domain) — updated instead of duplicating.` : `Added ${data.name}. SAMPLE vendors cleared.`)
    }
    if (dv?.punycode) setMsg((m) => m + ` Domain stored as punycode ${dv.domain}.`)
    setForm(blankForm()); setEditingId(null)
  }

  function startEdit(v: Vendor) { setForm(toForm(v)); setEditingId(v.id); setTab('Vendors') }

  function addIncident() {
    const target = incident.vendorId || vs[0]?.id
    if (!target || !incident.title.trim()) { setMsg('Pick a vendor and give the incident a title.'); return }
    if (incident.url.trim() && !sanitizeUrl(incident.url)) { setMsg('Incident link must be http(s) — other link types are rejected.'); return }
    const inc: Incident = {
      id: uid(), date: incident.date, title: incident.title.trim(),
      severity: incident.severity as Incident['severity'], status: incident.status as Incident['status'],
      url: sanitizeUrl(incident.url) || undefined,
    }
    setVs((xs) => xs.map((x) => (x.id === target ? { ...x, incidents: [...x.incidents, inc] } : x)))
    setIncident({ ...incident, title: '', url: '' })
    setMsg('Incident logged.')
  }

  function download(name: string, text: string) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    a.download = name; a.click(); URL.revokeObjectURL(a.href)
  }

  function importCsv() {
    const t = (document.getElementById('csv') as HTMLTextAreaElement).value
    const rows = parseCsv(t)
    if (!rows.length) { setMsg('No vendor rows found — check the header row (name,domain,…).'); return }
    const realRows = rows.filter((r) => !r.sample)
    const merged = mergeVendors(realRows.length ? clearSamples(vs) : vs, rows)
    setVs(merged.vendors)
    setMsg(`Imported: ${merged.added} added, ${merged.updated} updated (deduped by domain)${realRows.length ? ', SAMPLE cleared' : ''}.`)
  }

  function restoreBackup(text: string) {
    try {
      const restored = parseBackup(text)
      setVs(restored)
      setMsg(`Backup restored: ${restored.length} vendors (${restored.filter((v) => v.sample).length} SAMPLE).`)
    } catch (e: any) { setMsg('Restore failed: ' + e.message) }
  }

  const reminders = useMemo(() => {
    const out: { vendor: string; what: string; when: string; d: number }[] = []
    for (const v of real) {
      if (isDate(v.reviewDue) && days(v.reviewDue) <= 30) out.push({ vendor: v.name, what: days(v.reviewDue) < 0 ? 'Review overdue' : 'Review due', when: v.reviewDue, d: days(v.reviewDue) })
      if (isDate(v.contractEnd) && days(v.contractEnd) <= 60) out.push({ vendor: v.name, what: days(v.contractEnd) < 0 ? 'Contract ended' : 'Contract ends', when: v.contractEnd, d: days(v.contractEnd) })
      for (const e of v.evidence) if (isDate(e.expiry) && days(e.expiry) <= 30) out.push({ vendor: v.name, what: `${e.type} ${days(e.expiry) < 0 ? 'expired' : 'expires'}`, when: e.expiry, d: days(e.expiry) })
    }
    return out.sort((a, b) => a.d - b.d)
  }, [vs])

  const signalRows = (v: Vendor) => v.signals && (
    <details className="signals">
      <summary>Live signals — source &amp; checked-at</summary>
      {([['DMARC', v.signals.dmarc], ['SPF', v.signals.spf], ['RDAP registration', v.signals.rdap], ['Certificate (CT log)', v.signals.cert], ['security.txt', v.signals.securityTxt]] as const).map(([label, s]) => (
        <div key={label}><strong>{label}: {s.status}</strong> — {s.detail}<br /><small>Source: {s.source} · checked {new Date(s.checkedAt).toLocaleString()}</small></div>
      ))}
    </details>
  )

  return (
    <div className="app">
      <header>
        <div className="logo">◎</div>
        <div><h1>VENDORSCOPE</h1><p>Every vendor you trust with data — evidence, expiry, live domain check, review due.</p></div>
        <nav>{['Scope', 'Vendors', 'Reviews', 'Data'].map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</nav>
      </header>
      {msg && <div className="msg" role="status">{msg}</div>}
      {vs.some((v) => v.sample) && <div className="msg sample-note">SAMPLE register loaded — invented dates for real company names, excluded from averages, labelled in exports. Adding, importing or live-checking a real vendor clears samples automatically.</div>}

      {tab === 'Scope' && <>
        <section className="cards">
          <div className="card big"><b>{avg ?? '—'}</b><span>average trust score /100 (real vendors only)</span></div>
          <div className="card"><b>{real.length}</b><span>real vendors tracked{vs.length > real.length ? ` (+${vs.length - real.length} SAMPLE)` : ''}</span></div>
          <div className="card warn"><b>{overdue}</b><span>reviews overdue</span></div>
          <div className="card"><b>{realRanked.filter((x) => x.r.score < 60).length}</b><span>at risk / critical</span></div>
        </section>
        <section className="panel"><h2>Fix first — lowest trust</h2>
          {ranked.length ? ranked.map(({ v, r }) => (
            <div className="row" key={v.id}>
              <div className={'score ' + r.band.replace(' ', '')}>{r.score}</div>
              <div>
                <strong>{v.name}</strong>{v.sample && <span className="badge">SAMPLE</span>} · {v.domain || 'no domain'} · {r.band}
                {sanitizeUrl(v.website) && <> · <a href={sanitizeUrl(v.website)} target="_blank" rel="noreferrer">website</a></>}
                <br /><small>{r.reasons.join(' · ') || 'No deductions — evidence current, questionnaire complete.'}</small>
                {r.unknowns.length > 0 && <><br /><small className="unknown">Unknown (not deducted): {r.unknowns.join(' · ')}</small></>}
                {signalRows(v)}
              </div>
              <div className="rowbtns">
                <button disabled={busy === v.id} onClick={() => check(v)}>{busy === v.id ? 'Checking…' : 'Live check'}</button>
                <button onClick={() => startEdit(v)}>Edit</button>
              </div>
            </div>
          )) : <p>No vendors yet. Load SAMPLE or add your first vendor — score is transparent, every deduction listed, unknowns never deducted.</p>}
          {vs.length > 0 && <button className="primary" onClick={checkAll}>Check all domains live (DMARC/SPF · RDAP · cert · security.txt)</button>}
        </section>
      </>}

      {tab === 'Vendors' && <section className="panel">
        <h2>{editingId ? 'Edit vendor — every scored field' : 'Add vendor — every scored field'}</h2>
        <div className="form">
          <label>Vendor name<input placeholder="Acme Inc." value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>Domain (bare, for live checks)<input placeholder="acme.com" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} /></label>
          <label>Website (http/https only)<input placeholder="https://acme.com/trust" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></label>
          <label>Internal owner<input placeholder="IT / Finance…" value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} /></label>
          <label>Category<input value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></label>
          <label>Criticality
            <select value={form.criticality} onChange={(e) => setForm({ ...form, criticality: e.target.value as Criticality })}>
              {['unknown', 'critical', 'high', 'medium', 'low'].map((c) => <option key={c} value={c}>{c}</option>)}
            </select></label>
          <label>Data access<input placeholder="Payment tokens / customer PII / source code…" value={form.dataAccess} onChange={(e) => setForm({ ...form, dataAccess: e.target.value })} /></label>
          <label>Contract end<input type="date" value={form.contractEnd} onChange={(e) => setForm({ ...form, contractEnd: e.target.value })} /></label>
          <label>Review due<input type="date" value={form.reviewDue} onChange={(e) => setForm({ ...form, reviewDue: e.target.value })} /></label>
          <label>Questionnaire status
            <select value={form.qstatus} onChange={(e) => setForm({ ...form, qstatus: e.target.value })}>
              <option value="unknown">unknown</option><option value="not-sent">not sent</option>
              <option value="sent">sent / in progress</option><option value="complete">complete</option>
            </select></label>
          <label>Questions total<input type="number" min="0" value={form.qtotal} onChange={(e) => setForm({ ...form, qtotal: Number(e.target.value) })} /></label>
          <label>Questions answered<input type="number" min="0" value={form.qanswered} onChange={(e) => setForm({ ...form, qanswered: Number(e.target.value) })} /></label>
          <label>Subprocessors (; separated)<input placeholder="AWS; Google Cloud" value={form.subprocessors} onChange={(e) => setForm({ ...form, subprocessors: e.target.value })} /></label>
        </div>
        <h3>Security evidence</h3>
        {form.evidence.map((e, i) => (
          <div className="form evidence-row" key={i}>
            <label>Evidence type<input placeholder="SOC 2 Type II / ISO 27001 / PCI DSS" value={e.type} onChange={(ev) => setForm({ ...form, evidence: form.evidence.map((x, j) => (j === i ? { ...x, type: ev.target.value } : x)) })} /></label>
            <label>Expiry<input type="date" value={e.expiry} onChange={(ev) => setForm({ ...form, evidence: form.evidence.map((x, j) => (j === i ? { ...x, expiry: ev.target.value } : x)) })} /></label>
            <button onClick={() => setForm({ ...form, evidence: form.evidence.filter((_, j) => j !== i) })}>Remove evidence</button>
          </div>
        ))}
        <div className="btns">
          <button onClick={() => setForm({ ...form, evidence: [...form.evidence, { type: '', expiry: '' }] })}>+ Add evidence</button>
          <button className="primary" onClick={save}>{editingId ? 'Save changes' : 'Add vendor'}</button>
          {editingId && <button onClick={() => { setEditingId(null); setForm(blankForm()) }}>Cancel edit</button>}
        </div>

        <h3>Breach / incident log</h3>
        <div className="form">
          <label>Vendor
            <select value={incident.vendorId} onChange={(e) => setIncident({ ...incident, vendorId: e.target.value })}>
              <option value="">(first vendor)</option>
              {vs.map((v) => <option key={v.id} value={v.id}>{v.name}{v.sample ? ' (SAMPLE)' : ''}</option>)}
            </select></label>
          <label>Date<input type="date" value={incident.date} onChange={(e) => setIncident({ ...incident, date: e.target.value })} /></label>
          <label>Title<input placeholder="What happened" value={incident.title} onChange={(e) => setIncident({ ...incident, title: e.target.value })} /></label>
          <label>Severity
            <select value={incident.severity} onChange={(e) => setIncident({ ...incident, severity: e.target.value })}>
              {['critical', 'high', 'medium', 'low'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select></label>
          <label>Status
            <select value={incident.status} onChange={(e) => setIncident({ ...incident, status: e.target.value })}>
              <option value="open">open</option><option value="resolved">resolved</option>
            </select></label>
          <label>Link (http/https)<input placeholder="https://…" value={incident.url} onChange={(e) => setIncident({ ...incident, url: e.target.value })} /></label>
        </div>
        <div className="btns"><button onClick={addIncident}>Log incident</button></div>

        {ranked.map(({ v, r }) => (
          <div className="row" key={v.id}>
            <div className="score">{r.score}</div>
            <div>
              <strong>{v.name}</strong>{v.sample && <span className="badge">SAMPLE</span>} {v.criticality} · {v.dataAccess || 'data access unknown'}
              <br /><small>Evidence: {v.evidence.map((e) => `${e.type} exp ${e.expiry || 'unknown'}`).join(', ') || 'none'} · Subprocessors: {v.subprocessors.length} · Questionnaire {v.questionnaire.answered}/{v.questionnaire.total} ({v.questionnaire.status || 'unknown'}) · DMARC {v.dmarc || 'unchecked'} · SPF {v.spf === true ? 'present' : v.spf === false ? 'missing' : 'unknown'} · contract ends {v.contractEnd || 'unknown'}</small>
              {v.incidents.length > 0 && <div className="incidents">{v.incidents.map((i) => (
                <div key={i.id}><small>{i.date || 'date unknown'} · {i.severity} · {i.status} — {i.title}
                  {sanitizeUrl(i.url) && <> · <a href={sanitizeUrl(i.url)} target="_blank" rel="noreferrer">source</a></>}
                  {' '}<button className="mini" onClick={() => setVs(vs.map((x) => x.id === v.id ? { ...x, incidents: x.incidents.map((y) => y.id === i.id ? { ...y, status: y.status === 'open' ? 'resolved' : 'open' } : y) } : x))}>{i.status === 'open' ? 'Mark resolved' : 'Reopen'}</button>
                  {' '}<button className="mini" onClick={() => setVs(vs.map((x) => x.id === v.id ? { ...x, incidents: x.incidents.filter((y) => y.id !== i.id) } : x))}>Delete</button>
                </small></div>
              ))}</div>}
            </div>
            <div className="rowbtns">
              <button onClick={() => startEdit(v)}>Edit</button>
              <button onClick={() => setVs(vs.filter((x) => x.id !== v.id))}>Remove</button>
            </div>
          </div>
        ))}
      </section>}

      {tab === 'Reviews' && <section className="panel">
        <h2>Reminders — due soon or overdue (real vendors)</h2>
        {reminders.length ? reminders.map((r, i) => (
          <div className="row" key={i}><div><strong>{r.vendor}</strong> — {r.what}<br /><small>{r.when} ({r.d < 0 ? `${-r.d}d ago` : `in ${r.d}d`})</small></div></div>
        )) : <p>Nothing due in the next 30–60 days.</p>}
        <h2>Review calendar</h2>
        {[...vs].sort((a, b) => (a.reviewDue || '9999').localeCompare(b.reviewDue || '9999')).map((v) => (
          <div className="row" key={v.id}>
            <div><strong>{v.name}</strong>{v.sample && <span className="badge">SAMPLE</span>}<br />
              <small>Review due {v.reviewDue || 'unknown'}{isDate(v.reviewDue) ? ` (${days(v.reviewDue)}d)` : ''} · contract ends {v.contractEnd || 'unknown'}</small></div>
            <button onClick={() => setVs(vs.map((x) => x.id === v.id ? { ...x, reviewDue: new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10) } : x))}>Mark reviewed (+1y)</button>
          </div>
        ))}
      </section>}

      {tab === 'Data' && <section className="panel"><h2>Import / export</h2>
        <p>CSV columns: name,domain,website,category,owner,criticality,dataAccess,contractEnd,reviewDue,evidence (Type|YYYY-MM-DD; …),subprocessors (; separated),qtotal,qanswered,qstatus,dmarc,spf. Quoted fields with commas/newlines are supported. Re-importing updates by domain instead of duplicating.</p>
        <textarea id="csv" rows={6} placeholder="name,domain,owner,criticality,reviewDue,evidence,qtotal,qanswered" />
        <div className="btns">
          <button onClick={importCsv}>Import CSV (upsert)</button>
          <button onClick={() => download('vendorscope.csv', toCsv(vs))}>Export audit CSV</button>
          <button onClick={() => download('vendorscope-backup.json', makeBackup(vs))}>JSON backup</button>
          <label className="filebtn">Restore backup
            <input type="file" accept="application/json,.json" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) restoreBackup(await f.text()); e.target.value = '' }} />
          </label>
          <button onClick={() => { if (real.length) setMsg('SAMPLE not loaded — you already have real vendors; samples never mix into a real register.'); else setVs(sample()) }}>Load SAMPLE vendors</button>
          <button onClick={() => window.print()}>Print report</button>
        </div>
        <p><small>Backup restore replaces the register with the backup contents (round-trip safe, including live signals, incidents and SAMPLE flags). Exported CSV re-imports cleanly and is formula-guarded for spreadsheets.</small></p>
      </section>}

      <footer>VendorScope v0.2.0 · local-first, no login · unknown never deducts · score is a transparent aid, not a certification · Backend: Python FastAPI + PostgreSQL in server/</footer>
    </div>
  )
}
