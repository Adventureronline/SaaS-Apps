import { useEffect, useMemo, useState } from "react";
import { classify, duplicateRisk, parseImport, dedupeKey, guardTarget, isLocalTarget, sha256Hex, verifyGitHub, verifyStripe, toCsv, backoffSec, samples, uid, nowIso, type Delivery, type State } from "./lib";

const KEY = "deadletterdesk-v1";
const load = (): Delivery[] => { try { return JSON.parse(localStorage.getItem(KEY) || "[]"); } catch { return []; } };
const download = (name: string, text: string, type = "text/plain") => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); };

export default function App() {
  const [items, setItems] = useState<Delivery[]>(load);
  const [tab, setTab] = useState<"desk" | "import" | "signature" | "vault">("desk");
  const [filter, setFilter] = useState<string>("all");
  const [msg, setMsg] = useState("");
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<Partial<Delivery>[] | null>(null);
  const [form, setForm] = useState({ source: "", eventType: "", targetUrl: "https://httpbin.org/post", payload: '{\n  "id": "evt_123",\n  "type": "payment.succeeded"\n}', lastStatus: "503", lastError: "" });
  const [sig, setSig] = useState({ kind: "stripe", payload: "", header: "", secret: "", result: "" });
  const [busy, setBusy] = useState("");
  const [ack, setAck] = useState<Record<string, boolean>>({});

  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(items)); }, [items]);
  const counts = useMemo(() => ({
    inbox: items.filter((i) => i.state === "inbox" || i.state === "ready").length,
    delivered: items.filter((i) => i.state === "delivered").length,
    dead: items.filter((i) => i.state === "dead-letter").length,
    high: items.filter((i) => duplicateRisk(i).level === "high" && i.state !== "delivered").length,
  }), [items]);
  const shown = items.filter((i) => filter === "all" || i.state === filter || classify(i).kind === filter);

  const addRows = (rows: Partial<Delivery>[]) => {
    const seen = new Set(items.map(dedupeKey)); let added = 0, skipped = 0;
    const fresh: Delivery[] = [];
    for (const r of rows) {
      const d: Delivery = { id: uid(), source: r.source || "manual", eventType: r.eventType || "webhook", targetUrl: r.targetUrl || "", payload: r.payload || "{}", headers: r.headers || { "Content-Type": "application/json" }, lastStatus: r.lastStatus ?? null, lastError: r.lastError || "", state: "inbox", attempts: [], createdAt: nowIso() };
      if (seen.has(dedupeKey(d))) { skipped++; continue; }
      seen.add(dedupeKey(d)); fresh.push(d); added++;
    }
    setItems([...fresh, ...items]); setPreview(null);
    setMsg(`Imported ${added} parcel(s), skipped ${skipped} duplicate(s).`);
  };

  const replay = async (d: Delivery) => {
    const guard = guardTarget(d.targetUrl);
    if (guard) { setMsg(guard); return; }
    const risk = duplicateRisk(d); const hash = await sha256Hex(d.payload);
    const warn = [
      `RE-POST this exact payload?`, ``, `Target: ${d.targetUrl}`, `Payload SHA-256: ${hash.slice(0, 16)}…`,
      `Classification: ${classify(d).kind.toUpperCase()} · Duplicate risk: ${risk.level.toUpperCase()}`,
      risk.why, isLocalTarget(d.targetUrl) ? "⚠ Local/LAN target." : "⚠ This is a REAL send. If this is production, a duplicate can double-charge/double-ship.",
    ].join("\n");
    if (!confirm(warn)) return;
    setBusy(d.id);
    const t0 = performance.now(); let status: number | null = null, note = "";
    try {
      const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 15000);
      const r = await fetch(d.targetUrl, { method: "POST", headers: { "Content-Type": "application/json", ...d.headers }, body: d.payload, signal: ctrl.signal });
      clearTimeout(to); status = r.status;
      const body = (await r.text()).slice(0, 200);
      note = r.ok ? `Delivered. Response excerpt: ${body}` : `Receiver answered ${r.status}. ${body}`;
    } catch (e: any) {
      note = e?.name === "AbortError" ? "Timeout after 15s — outcome UNKNOWN, may have landed." : `Network/CORS error: ${e?.message || e} — outcome unknown, not proven failed.`;
    }
    const latency = Math.round(performance.now() - t0);
    setItems((prev) => prev.map((i) => i.id === d.id ? {
      ...i, lastStatus: status, lastError: status === null ? note : "",
      state: (status !== null && status >= 200 && status < 300 ? "delivered" : i.attempts.length + 1 >= 5 ? "dead-letter" : "ready") as State,
      attempts: [...i.attempts, { at: nowIso(), status, latencyMs: latency, note }],
    } : i));
    setBusy(""); setMsg(status !== null && status < 300 ? "Replay landed ✓ postmarked delivered." : `Replay attempt recorded (${status ?? "no answer"}). Next backoff suggestion: ${backoffSec(d.attempts.length + 1)}s.`);
  };

  const checkSig = async () => {
    if (!sig.secret) { setSig({ ...sig, result: "Enter the secret for this check only — it is never stored." }); return; }
    const r = sig.kind === "github"
      ? { ok: await verifyGitHub(sig.payload, sig.header, sig.secret), why: "" }
      : await verifyStripe(sig.payload, sig.header, sig.secret);
    setSig({ ...sig, secret: "", result: r.ok ? `✓ VALID. ${r.why} Secret cleared from the form.` : `✗ INVALID. ${r.why} Secret cleared from the form.` });
  };

  return (
    <div className="wrap">
      <header>
        <div className="logo">✉</div>
        <div><h1>DEADLETTERDESK</h1><p>This webhook failed — is it safe to send it again, and did the replay actually land?</p></div>
        <nav>
          {(["desk", "import", "signature", "vault"] as const).map((t) => <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{t === "desk" ? "Sorting Desk" : t === "import" ? "Intake" : t === "signature" ? "Signature Desk" : "Vault"}</button>)}
        </nav>
      </header>
      <div className="stripe" />
      {msg && <div className="msg">{msg}</div>}

      {tab === "desk" && <>
        <section className="hero">
          <div><b>{counts.inbox}</b><span>on the desk</span></div>
          <div><b className="green">{counts.delivered}</b><span>delivered</span></div>
          <div><b className="red">{counts.dead}</b><span>dead-letter shelf</span></div>
          <div><b className="amber">{counts.high}</b><span>high duplicate risk</span></div>
        </section>
        <p className="honest">DeadLetterDesk recovers deliveries <b>you bring it</b> — it is not a public 24/7 receiver sitting in front of production webhooks. Replay is a real send from this device; timeout = outcome unknown, never quietly "failed".</p>
        <div className="filters">
          {["all", "inbox", "ready", "delivered", "dead-letter", "retryable", "permanent", "unknown"].map((f) => <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{f}</button>)}
          {items.length === 0 && <button className="primary" onClick={() => setItems(samples())}>Load SAMPLE parcels</button>}
        </div>
        {shown.length === 0 && <div className="empty">The desk is clear. Bring a failed delivery via Intake, or load samples.</div>}
        <div className="grid">
          {shown.map((d) => { const c = classify(d); const r = duplicateRisk(d); return (
            <article key={d.id} className="parcel">
              <div className={`stamp ${c.kind}`}>{c.kind}</div>
              {r.level === "high" && d.state !== "delivered" && <div className="stamp risk">duplicate risk</div>}
              <h3>{d.source} · {d.eventType} {d.sample && <em>SAMPLE</em>}</h3>
              <p className="mono">{d.targetUrl}</p>
              <p>{c.why}</p><p className="riskline">Duplicate risk <b>{r.level}</b> — {r.why}</p>
              <details><summary>Payload + postmark timeline ({d.attempts.length})</summary>
                <pre>{d.payload}</pre>
                {d.attempts.map((a, i) => <p key={i} className="mono">◉ {new Date(a.at).toLocaleString()} · {a.status ?? "no answer"} · {a.latencyMs ?? "—"}ms · {a.note}</p>)}
              </details>
              {r.level === "high" && d.state !== "delivered" && <div className="frank">⚠ DO NOT DOUBLE-FRANK — duplicate risk is HIGH.
                <label><input type="checkbox" checked={!!ack[d.id]} onChange={(e) => setAck({ ...ack, [d.id]: e.target.checked })} /> I understand this may already have landed and replay can duplicate it. Arm replay.</label></div>}
              <div className="row">
                <button className="primary" disabled={busy === d.id || d.state === "delivered" || (r.level === "high" && !ack[d.id])} onClick={() => replay(d)}>{busy === d.id ? "Re-posting…" : "↩ Replay exact payload"}</button>
                <button onClick={() => setItems(items.map((i) => i.id === d.id ? { ...i, state: "dead-letter" } : i))}>Dead-letter shelf</button>
                <button onClick={() => setItems(items.filter((i) => i.id !== d.id))}>Discard</button>
              </div>
              <p className="state">State: {d.state} · last status {d.lastStatus ?? "—"}{d.lastError ? ` · ${d.lastError}` : ""}</p>
            </article>); })}
        </div>
      </>}

      {tab === "import" && <section className="panel">
        <h2>Intake — bring a failed delivery</h2>
        <label>Source<input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} placeholder="Stripe / GitHub / Shopify…" /></label>
        <label>Event type<input value={form.eventType} onChange={(e) => setForm({ ...form, eventType: e.target.value })} placeholder="payment_intent.succeeded" /></label>
        <label>Target URL (replay destination)<input value={form.targetUrl} onChange={(e) => setForm({ ...form, targetUrl: e.target.value })} /></label>
        <label>Exact payload<textarea rows={6} value={form.payload} onChange={(e) => setForm({ ...form, payload: e.target.value })} /></label>
        <div className="row"><label>Last status<input value={form.lastStatus} onChange={(e) => setForm({ ...form, lastStatus: e.target.value })} placeholder="503" /></label>
        <label>or error<input value={form.lastError} onChange={(e) => setForm({ ...form, lastError: e.target.value })} placeholder="timeout after 10s" /></label></div>
        <button className="primary" onClick={() => addRows([{ ...form, lastStatus: form.lastStatus ? Number(form.lastStatus) : null }])}>Stamp onto desk</button>
        <h2>Bulk import (JSON array or CSV)</h2>
        <textarea rows={7} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='[{"source":"Stripe","type":"x","url":"https://…","payload":{"id":"evt_1"},"status":503}]' />
        <div className="row"><button onClick={() => { const r = parseImport(importText); if (r.error) setMsg(r.error); else setPreview(r.rows); }}>Preview import</button></div>
        {preview && <div className="preview"><p>{preview.length} parcel(s) ready. Duplicates (same target + payload) are skipped.</p>
          {preview.slice(0, 8).map((r, i) => <p key={i} className="mono">{r.source} · {r.eventType} · {r.targetUrl} · status {r.lastStatus ?? "—"}</p>)}
          <button className="primary" onClick={() => addRows(preview)}>Apply import</button></div>}
        <h2>Test presets</h2>
        <p>Replay a sample to a known endpoint first: <b>https://httpbin.org/post</b> (echoes, 200), <b>https://httpbin.org/status/500</b>, <b>https://httpbin.org/status/429</b> — verified live, CORS open.</p>
      </section>}

      {tab === "signature" && <section className="panel notary">
        <h2>✒ Signature desk — notary box — local only</h2>
        <p>Secret is typed for this one check, used in memory, then cleared. Never stored, never exported, never sent anywhere.</p>
        <label>Scheme<select value={sig.kind} onChange={(e) => setSig({ ...sig, kind: e.target.value })}><option value="stripe">Stripe (t=…,v1=…, 5-min window)</option><option value="github">GitHub (sha256=…)</option></select></label>
        <label>Exact raw payload<textarea rows={6} value={sig.payload} onChange={(e) => setSig({ ...sig, payload: e.target.value })} /></label>
        <label>Signature header<input value={sig.header} onChange={(e) => setSig({ ...sig, header: e.target.value })} placeholder={sig.kind === "stripe" ? "t=…,v1=…" : "sha256=…"} /></label>
        <label>Secret (per-check only)<input type="password" value={sig.secret} onChange={(e) => setSig({ ...sig, secret: e.target.value })} autoComplete="off" /></label>
        <button className="primary" onClick={checkSig}>Verify locally</button>
        {sig.result && <p className="result">{sig.result}</p>}
      </section>}

      {tab === "vault" && <section className="panel">
        <h2>Vault</h2>
        <div className="row">
          <button onClick={() => download("deadletterdesk-report.csv", toCsv(items), "text/csv")}>Export evidence CSV</button>
          <button onClick={() => download("deadletterdesk-backup.json", JSON.stringify(items, null, 2), "application/json")}>JSON backup</button>
          <button onClick={() => window.print()}>Print report</button>
          <button onClick={() => { if (confirm("Clear all parcels on this device?")) setItems([]); }}>Clear desk</button>
        </div>
        <label>Restore backup<input type="file" accept=".json" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { setItems(JSON.parse(await f.text())); setMsg("Backup restored."); } catch { setMsg("That file is not a valid backup."); } }} /></label>
        <p className="honest">Limits: no hosted receiver, no background retries while closed, CORS-blocked targets report outcome-unknown, secrets never stored. Data lives on this device; JSON moves PC ↔ phone.</p>
      </section>}
    </div>
  );
}
