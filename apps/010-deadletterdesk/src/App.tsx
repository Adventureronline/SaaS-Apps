import { useEffect, useMemo, useRef, useState } from "react";
import { classify, duplicateRisk, parseImport, dedupeKey, guardTarget, isLocalTarget, sha256Hex, verifyGitHub, verifyStripe, verifyShopify, verifySlack, verifyTwilio, toCsv, exportRedacted, makeBackup, parseBackup, mergeDeliveries, updateDelivery, deskCounts, stateAfterReplay, backoffSec, failedAttempts, relativeTime, normalizeDeliveries, validStatus, samples, nowIso, type Delivery } from "./lib";

const KEY = "deadletterdesk-v1";
const load = (): Delivery[] => {
  try {
    const stored = normalizeDeliveries(JSON.parse(localStorage.getItem(KEY) || "[]"));
    // ?samples=1 deep link: first-run demo / screenshot seed, never overwrites real parcels.
    if (stored.length === 0 && new URLSearchParams(location.search).has("samples")) return samples();
    return stored;
  } catch { return []; }
};
const download = (name: string, text: string, type = "text/plain") => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export default function App() {
  const [items, setItems] = useState<Delivery[]>(load);
  const [tab, setTab] = useState<"desk" | "import" | "signature" | "vault">("desk");
  const [filter, setFilter] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [msg, setMsg] = useState("");
  const [importText, setImportText] = useState("");
  const [preview, setPreview] = useState<{ rows: Partial<Delivery>[]; preset: string; skipped: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ source: "", eventType: "", targetUrl: "", payload: "", lastStatus: "", lastError: "" });
  const [form, setForm] = useState({ source: "", eventType: "", targetUrl: "https://httpbin.org/post", payload: '{\n  "id": "evt_1Q8xK2LmNoPqRsTuVwXyZ",\n  "type": "payment_intent.succeeded",\n  "data": { "object": { "amount": 12999, "currency": "usd" } }\n}', lastStatus: "503", lastError: "" });
  const [sig, setSig] = useState({ kind: "stripe", payload: "", header: "", secret: "", timestamp: "", url: "", result: "" });
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [ack, setAck] = useState<Record<string, boolean>>({});
  const quotaWarned = useRef(false);

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(items)); }
    catch { if (!quotaWarned.current) { quotaWarned.current = true; setMsg("⚠ This device's storage is full — parcels will not survive a restart. Export a JSON backup from the Vault."); } }
  }, [items]);

  const counts = useMemo(() => deskCounts(items), [items]); // real parcels only — samples never in totals
  const q = query.trim().toLowerCase();
  const shown = items.filter((i) =>
    (filter === "all" || i.state === filter || classify(i).kind === filter) &&
    (!q || `${i.source} ${i.eventType} ${i.targetUrl} ${i.payload}`.toLowerCase().includes(q)));
  const sampleCount = items.filter((i) => i.sample).length;

  const addRows = (rows: Partial<Delivery>[]) => {
    const r = mergeDeliveries(items, rows);
    setItems(r.items); setPreview(null);
    const bits = [
      r.added ? `Stamped ${r.added} parcel(s) onto the desk` : "Nothing added",
      r.skippedDuplicates ? `skipped ${r.skippedDuplicates} duplicate(s)` : "",
      r.purgedSamples ? `auto-cleared ${r.purgedSamples} SAMPLE parcel(s) — first real parcel on the desk` : "",
    ].filter(Boolean);
    setMsg(bits.join(", ") + ".");
    if (r.added) setTab("desk");
  };

  const startEdit = (d: Delivery) => {
    setEditing(d.id);
    setEditForm({ source: d.source, eventType: d.eventType, targetUrl: d.targetUrl, payload: d.payload,
      lastStatus: d.lastStatus === null ? "" : String(d.lastStatus), lastError: d.lastError });
  };
  const saveEdit = (d: Delivery) => {
    if (editForm.targetUrl.trim()) {
      const guard = guardTarget(editForm.targetUrl.trim());
      if (guard) { setMsg(guard); return; }
    }
    if (!editForm.payload.trim()) { setMsg("Payload is empty — a parcel needs the exact body that failed."); return; }
    const status = editForm.lastStatus.trim() ? validStatus(Number(editForm.lastStatus)) : null;
    if (editForm.lastStatus.trim() && status === null) { setMsg("Last status must be a whole number between 100 and 599, or blank if there was no answer."); return; }
    const patch = { source: editForm.source.trim() || d.source, eventType: editForm.eventType.trim() || d.eventType,
      targetUrl: editForm.targetUrl.trim(), payload: editForm.payload, lastStatus: status, lastError: editForm.lastError };
    if (items.some((i) => i.id !== d.id && dedupeKey(i) === dedupeKey({ ...d, ...patch }))) {
      setMsg("That edit would duplicate another parcel (same target + payload) — not saved."); return;
    }
    setItems(updateDelivery(items, d.id, patch));
    setEditing(null); setMsg("Parcel edited in place — attempts and provenance kept.");
  };

  const submitForm = () => {
    const guard = guardTarget(form.targetUrl.trim());
    if (guard) { setMsg(guard); return; }
    if (!form.payload.trim()) { setMsg("Payload is empty — paste the exact body that failed."); return; }
    const status = form.lastStatus.trim() ? validStatus(Number(form.lastStatus)) : null;
    if (form.lastStatus.trim() && status === null) { setMsg("Last status must be a whole number between 100 and 599, or blank if there was no answer."); return; }
    addRows([{ ...form, targetUrl: form.targetUrl.trim(), lastStatus: status }]);
  };

  const replay = async (d: Delivery) => {
    if (busy.has(d.id)) return;
    if (!d.targetUrl.trim()) { setMsg("This parcel has no replay target yet (provider exports often omit it) — Edit it in place and add the target URL first."); return; }
    const guard = guardTarget(d.targetUrl);
    if (guard) { setMsg(guard); return; }
    const risk = duplicateRisk(d); const hash = await sha256Hex(d.payload);
    const warn = [
      `RE-POST this exact payload?`, ``, `Target: ${d.targetUrl}`, `Payload SHA-256: ${hash.slice(0, 16)}…`,
      `Classification: ${classify(d).kind.toUpperCase()} · Duplicate risk: ${risk.level.toUpperCase()}`,
      risk.why, isLocalTarget(d.targetUrl) ? "⚠ Local/LAN target." : "⚠ This is a REAL send. If this is production, a duplicate can double-charge/double-ship.",
    ].join("\n");
    if (!confirm(warn)) return;
    setBusy((b) => new Set(b).add(d.id));
    const t0 = performance.now(); let status: number | null = null, note = "";
    try {
      const ctrl = new AbortController(); const to = setTimeout(() => ctrl.abort(), 15000);
      const r = await fetch(d.targetUrl, { method: "POST", headers: { "Content-Type": "application/json", ...d.headers }, body: d.payload, signal: ctrl.signal, redirect: "manual" });
      clearTimeout(to); status = r.status;
      const body = (await r.text()).slice(0, 200);
      note = r.ok ? `Delivered. Response excerpt: ${body}`
        : r.status >= 300 && r.status < 400 ? `Receiver answered ${r.status} redirect — payload NOT accepted at this URL, redirects are not followed. Counts toward the dead-letter shelf. ${body}`
        : `Receiver answered ${r.status}. ${body}`;
    } catch (e: any) {
      note = e?.name === "AbortError" ? "Timeout after 15s — outcome UNKNOWN, may have landed." : `Network/CORS error: ${e?.message || e} — outcome unknown, not proven failed.`;
    }
    const latency = Math.round(performance.now() - t0);
    const landed = status !== null && status >= 200 && status < 300;
    setItems((prev) => prev.map((i) => i.id === d.id ? {
      ...i, lastStatus: status, lastError: status === null ? note : "",
      state: stateAfterReplay(i, status),
      attempts: [...i.attempts, { at: nowIso(), status, latencyMs: latency, note }],
    } : i));
    setBusy((b) => { const n = new Set(b); n.delete(d.id); return n; });
    setAck((a) => ({ ...a, [d.id]: false }));
    setMsg(landed ? "Replay landed ✓ postmarked delivered."
      : status === null ? "Replay outcome UNKNOWN — it may have landed. Duplicate risk re-rated before any next try; do not assume it failed."
      : `Replay attempt recorded (${status}). Suggested wait before next try: ${backoffSec(failedAttempts(d) + 1)}s.`);
  };

  const checkSig = async () => {
    const fail = (result: string) => setSig({ ...sig, secret: "", result });
    if (!sig.payload.trim() || !sig.header.trim()) { fail("Paste the exact raw payload and the signature header first. Secret cleared."); return; }
    if (!sig.secret) { fail("Enter the secret for this check only — it is never stored."); return; }
    let r: { ok: boolean; why: string };
    if (sig.kind === "github")
      r = { ok: await verifyGitHub(sig.payload, sig.header, sig.secret), why: "GitHub sha256= HMAC checked against the exact payload." };
    else if (sig.kind === "shopify") r = await verifyShopify(sig.payload, sig.header, sig.secret);
    else if (sig.kind === "slack") r = await verifySlack(sig.payload, sig.header, sig.timestamp, sig.secret);
    else if (sig.kind === "twilio") r = await verifyTwilio(sig.url, sig.payload, sig.header, sig.secret);
    else r = await verifyStripe(sig.payload, sig.header, sig.secret);
    setSig({ ...sig, secret: "", result: r.ok ? `✓ VALID. ${r.why} Secret cleared from the form.` : `✗ INVALID. ${r.why} Secret cleared from the form.` });
  };

  return (
    <div className="wrap">
      <header>
        <div className="logo" aria-hidden="true">✉</div>
        <div><h1>DEADLETTERDESK</h1><p>This webhook failed — is it safe to send it again, and did the replay actually land?</p></div>
        <nav aria-label="Desk sections">
          {([["desk", "Sorting Desk"], ["import", "Intake"], ["signature", "Signature Desk"], ["vault", "Vault"]] as const).map(([t, label]) =>
            <button key={t} className={tab === t ? "on" : ""} aria-pressed={tab === t} onClick={() => setTab(t)}>{label}</button>)}
        </nav>
      </header>
      <div className="stripe" aria-hidden="true" />
      {msg && <div className="msg" role="status"><span>{msg}</span><button className="msgx" aria-label="Dismiss message" onClick={() => setMsg("")}>×</button></div>}

      {tab === "desk" && <>
        <section className="hero" aria-label="Desk counts">
          <div><b>{counts.inbox}</b><span>on the desk</span></div>
          <div><b className="green">{counts.delivered}</b><span>delivered</span></div>
          <div><b className="red">{counts.dead}</b><span>dead-letter shelf</span></div>
          <div><b className="amber">{counts.high}</b><span>high duplicate risk</span></div>
        </section>
        {counts.samples > 0 && <p className="fineprint">{counts.samples} SAMPLE parcel(s) on the desk — labelled, and not counted in the totals above. Your first real parcel auto-clears them.</p>}
        <p className="honest">DeadLetterDesk recovers deliveries <b>you bring it</b> — it is not a public 24/7 receiver sitting in front of production webhooks. Replay is a real send from this device; timeout = outcome unknown, never quietly "failed".</p>

        {items.length === 0 ? (
          <section className="onboard">
            <h2>First shift at the desk — 3 steps</h2>
            <ol>
              <li><b>Bring a failed delivery.</b> Paste it in Intake (or bulk-import JSON/CSV from your provider's dashboard).</li>
              <li><b>Read the stamps.</b> Retryable, permanent, or unknown — plus the duplicate-risk rating <i>before</i> you send anything.</li>
              <li><b>Replay the exact payload</b> only when it's safe, and watch the postmark timeline prove whether it landed.</li>
            </ol>
            <div className="row">
              <button className="primary" onClick={() => addRows(samples())}>Load SAMPLE parcels</button>
              <button onClick={() => setTab("import")}>Bring my own delivery →</button>
            </div>
            <p className="fineprint">Samples are labelled SAMPLE, timestamped like this morning's failures, and replay safely to httpbin.org — try the timeout parcel with no dedupe id and feel the DO NOT DOUBLE-FRANK gate.</p>
          </section>
        ) : <>
          <div className="filters">
            {["all", "inbox", "ready", "delivered", "dead-letter", "retryable", "permanent", "unknown"].map((f) =>
              <button key={f} className={filter === f ? "on" : ""} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}
            <input className="search" type="search" placeholder="Search source, event, URL, payload…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search parcels" />
            <button onClick={() => addRows(samples())}>Load SAMPLE parcels</button>
            {sampleCount > 0 && <button onClick={() => { setItems(items.filter((i) => !i.sample)); setMsg(`Cleared ${sampleCount} SAMPLE parcel(s). Your own parcels are untouched.`); }}>Clear samples</button>}
          </div>
          {shown.length === 0 && <div className="empty">No parcels match this filter{query ? ` and “${query}”` : ""}. <button onClick={() => { setFilter("all"); setQuery(""); }}>Show everything</button></div>}
          <div className="grid">
            {shown.map((d) => { const c = classify(d); const r = duplicateRisk(d); return (
              <article key={d.id} className="parcel">
                <div className={`stamp ${c.kind}`}>{c.kind}</div>
                {r.level === "high" && d.state !== "delivered" && <div className="stamp risk">duplicate risk</div>}
                <h3>{d.source} · {d.eventType} {d.sample && <em>SAMPLE</em>}</h3>
                <p className="mono">{d.targetUrl || "⚠ no replay target yet — Edit to add the URL this should be re-sent to"}</p>
                <p>{c.why}</p>
                <p className="riskline">Duplicate risk <b className={`risk-${r.level}`}>{r.level}</b> — {r.why}</p>
                {r.idempotencyKey && <p className="mono fineprint">dedupe id: {r.idempotencyKey}</p>}
                <details><summary>Payload + postmark timeline ({d.attempts.length})</summary>
                  <pre>{d.payload}</pre>
                  {d.attempts.map((a, i) => <p key={i} className="mono">◉ {new Date(a.at).toLocaleString()} ({relativeTime(a.at)}) · {a.status ?? "no answer"} · {a.latencyMs ?? "—"}ms · {a.note}</p>)}
                </details>
                {editing === d.id && <div className="preview">
                  <label>Source<input value={editForm.source} onChange={(e) => setEditForm({ ...editForm, source: e.target.value })} /></label>
                  <label>Event type<input value={editForm.eventType} onChange={(e) => setEditForm({ ...editForm, eventType: e.target.value })} /></label>
                  <label>Target URL<input value={editForm.targetUrl} onChange={(e) => setEditForm({ ...editForm, targetUrl: e.target.value })} placeholder="https://your-service.example/webhooks/…" /></label>
                  <label>Exact payload<textarea rows={5} value={editForm.payload} onChange={(e) => setEditForm({ ...editForm, payload: e.target.value })} /></label>
                  <div className="row"><label>Last status<input inputMode="numeric" value={editForm.lastStatus} onChange={(e) => setEditForm({ ...editForm, lastStatus: e.target.value })} placeholder="blank = no answer" /></label>
                  <label>or error<input value={editForm.lastError} onChange={(e) => setEditForm({ ...editForm, lastError: e.target.value })} /></label></div>
                  <div className="row"><button className="primary" onClick={() => saveEdit(d)}>Save edit</button>
                  <button onClick={() => setEditing(null)}>Cancel</button></div>
                </div>}
                {r.level === "high" && d.state !== "delivered" && <div className="frank">⚠ DO NOT DOUBLE-FRANK — duplicate risk is HIGH.
                  <label><input type="checkbox" checked={!!ack[d.id]} onChange={(e) => setAck({ ...ack, [d.id]: e.target.checked })} /> I understand this may already have landed and replay can duplicate it. Arm replay.</label></div>}
                <div className="row">
                  <button className="primary" disabled={busy.has(d.id) || d.state === "delivered" || (r.level === "high" && !ack[d.id])} onClick={() => replay(d)}>{busy.has(d.id) ? "Re-posting…" : "↩ Replay exact payload"}</button>
                  {d.state === "dead-letter"
                    ? <button onClick={() => setItems(items.map((i) => i.id === d.id ? { ...i, state: "ready" } : i))}>Back to desk</button>
                    : d.state !== "delivered" && <button onClick={() => setItems(items.map((i) => i.id === d.id ? { ...i, state: "dead-letter" } : i))}>Dead-letter shelf</button>}
                  <button onClick={() => editing === d.id ? setEditing(null) : startEdit(d)}>{editing === d.id ? "Close edit" : "Edit"}</button>
                  <button onClick={() => { if (confirm(`Discard this ${d.source} ${d.eventType} parcel permanently?`)) setItems(items.filter((i) => i.id !== d.id)); }}>Discard</button>
                </div>
                <p className="state">State: {d.state} · arrived {relativeTime(d.createdAt)} · last status {d.lastStatus ?? "—"}{d.lastError ? ` · ${d.lastError}` : ""}{d.provenance ? ` · via ${d.provenance}` : ""}{d.checkedAt ? ` · checked ${relativeTime(d.checkedAt)}` : ""}</p>
              </article>); })}
          </div>
        </>}
      </>}

      {tab === "import" && <section className="panel">
        <h2>Intake — bring a failed delivery</h2>
        <label>Source<input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} placeholder="Stripe / GitHub / Shopify…" /></label>
        <label>Event type<input value={form.eventType} onChange={(e) => setForm({ ...form, eventType: e.target.value })} placeholder="payment_intent.succeeded" /></label>
        <label>Target URL (replay destination)<input value={form.targetUrl} onChange={(e) => setForm({ ...form, targetUrl: e.target.value })} /></label>
        <label>Exact payload<textarea rows={6} value={form.payload} onChange={(e) => setForm({ ...form, payload: e.target.value })} /></label>
        <div className="row"><label>Last status<input inputMode="numeric" value={form.lastStatus} onChange={(e) => setForm({ ...form, lastStatus: e.target.value })} placeholder="503" /></label>
        <label>or error (blank status)<input value={form.lastError} onChange={(e) => setForm({ ...form, lastError: e.target.value })} placeholder="timeout after 10s" /></label></div>
        <button className="primary" onClick={submitForm}>Stamp onto desk</button>
        <h2>Bulk import — Stripe / GitHub / Svix exports auto-detected</h2>
        <p>Paste a Stripe event (or event list), a GitHub webhook-delivery export, or Svix messages/attempts — the preset is detected and named in the preview, bad rows are skipped and counted, and re-importing the same export dedupes. Provider exports often omit the replay target: those parcels arrive target-less and you Edit the target in on the desk. Generic JSON arrays and CSV still work.</p>
        <textarea rows={7} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder='[{"source":"Stripe","type":"payment_intent.succeeded","url":"https://…","payload":{"id":"evt_1"},"status":503}]' aria-label="Bulk import text" />
        <div className="row"><button onClick={() => { const r = parseImport(importText); if (r.error) { setMsg(r.error); setPreview(null); } else setPreview(r); }}>Preview import</button></div>
        {preview && <div className="preview"><p><b>{preview.preset}</b> preset detected — {preview.rows.length} parcel(s) ready{preview.skipped ? `, ${preview.skipped} bad row(s) skipped` : ""}. Duplicates (same target + payload) are skipped on apply.</p>
          {preview.rows.slice(0, 8).map((r, i) => <p key={i} className="mono">{r.source} · {r.eventType} · {r.targetUrl || "(no target in export — edit after import)"} · status {r.lastStatus ?? "unknown"}</p>)}
          {preview.rows.length > 8 && <p className="fineprint">…and {preview.rows.length - 8} more.</p>}
          <button className="primary" onClick={() => addRows(preview.rows)}>Apply import</button></div>}
        <h2>Test presets</h2>
        <p>Replay a sample to a known endpoint first: <b>https://httpbin.org/post</b> (echoes, 200), <b>https://httpbin.org/status/500</b>, <b>https://httpbin.org/status/429</b> — verified live, CORS open.</p>
      </section>}

      {tab === "signature" && <section className="panel notary">
        <h2>✒ Signature desk — notary box — local only</h2>
        <p>Secret is typed for this one check, used in memory, then cleared. Never stored, never exported, never sent anywhere. Stripe headers with several <span className="mono">v1=</span> values (secret rotation) are accepted if any one matches. A tampered body or wrong secret fails every scheme.</p>
        <label>Scheme<select value={sig.kind} onChange={(e) => setSig({ ...sig, kind: e.target.value })}>
          <option value="stripe">Stripe (t=…,v1=…, 5-min window)</option>
          <option value="github">GitHub (sha256=…)</option>
          <option value="shopify">Shopify (X-Shopify-Hmac-Sha256, base64)</option>
          <option value="slack">Slack (v0=…, 5-min window)</option>
          <option value="twilio">Twilio (X-Twilio-Signature, URL + sorted params)</option>
        </select></label>
        {sig.kind === "twilio" && <label>Exact webhook URL Twilio called<input value={sig.url} onChange={(e) => setSig({ ...sig, url: e.target.value })} placeholder="https://your-service.example/twilio/hook" /></label>}
        {sig.kind === "slack" && <label>X-Slack-Request-Timestamp<input inputMode="numeric" value={sig.timestamp} onChange={(e) => setSig({ ...sig, timestamp: e.target.value })} placeholder="1700000000" /></label>}
        <label>{sig.kind === "twilio" ? "Form params (MessageSid=…&MessageStatus=… or JSON object)" : "Exact raw payload"}<textarea rows={6} value={sig.payload} onChange={(e) => setSig({ ...sig, payload: e.target.value })} /></label>
        <label>Signature header<input value={sig.header} onChange={(e) => setSig({ ...sig, header: e.target.value })} placeholder={sig.kind === "stripe" ? "t=…,v1=…" : sig.kind === "github" ? "sha256=…" : sig.kind === "slack" ? "v0=…" : "base64 signature"} /></label>
        <label>Secret (per-check only)<input type="password" value={sig.secret} onChange={(e) => setSig({ ...sig, secret: e.target.value })} autoComplete="off" /></label>
        <button className="primary" onClick={checkSig}>Verify locally</button>
        {sig.result && <p className="result" role="status">{sig.result}</p>}
      </section>}

      {tab === "vault" && <section className="panel">
        <h2>Vault</h2>
        <div className="row">
          <button onClick={() => download("deadletterdesk-report.csv", toCsv(items), "text/csv")}>Export evidence CSV (redacted)</button>
          <button onClick={() => download("deadletterdesk-share.json", exportRedacted(items), "application/json")}>Share JSON (redacted)</button>
          <button onClick={() => download("deadletterdesk-backup.json", makeBackup(items), "application/json")}>Private JSON backup (full payloads)</button>
          <button onClick={() => window.print()}>Print report</button>
          {sampleCount > 0 && <button onClick={() => setItems(items.filter((i) => !i.sample))}>Clear {sampleCount} SAMPLE parcel(s)</button>}
          <button onClick={() => { if (confirm("Clear all parcels on this device?")) setItems([]); }}>Clear desk</button>
        </div>
        <label>Restore backup<input type="file" accept=".json" onChange={async (e) => {
          const f = e.target.files?.[0]; if (!f) return;
          try {
            const r = parseBackup(await f.text());
            if (r.error) { setMsg(r.error); return; }
            setItems(r.items); setMsg(`Backup restored: ${r.items.length} parcel(s)${r.skipped ? `, ${r.skipped} bad/duplicate row(s) skipped` : ""}.`);
          } catch { setMsg("That file is not a valid backup — desk unchanged."); }
          e.target.value = "";
        }} /></label>
        <p className="honest">Exports for sharing are redacted first: secret-like keys (authorization, api_key, token, password, signature…) and values (sk_live…, Bearer…) are masked, and SAMPLE parcels are labelled, never passed off as real. The private backup keeps payloads exactly as stored for restore — keep that file safe; it excludes samples. Limits: no hosted receiver, no background retries while closed, CORS/network failures report outcome-unknown (may have landed), signing secrets never stored. Data lives on this device; JSON moves PC ↔ phone.</p>
      </section>}
    </div>
  );
}
