// Live proof against real endpoints, exercising the app's own lib logic.
// Run: npx vite-node scripts/live-proof.ts
import { createHmac } from "node:crypto";
import { classify, duplicateRisk, samples, verifyGitHub, verifyStripe } from "../src/lib";

let failures = 0;
const check = (name: string, ok: boolean, detail: string) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name} — ${detail}`);
  if (!ok) failures++;
};

const payload = samples()[0]!.payload; // realistic Stripe payment_intent.succeeded

// 1. Echo endpoint: exact payload round-trips, 200 = delivered/permanent stamp.
{
  const t = Date.now();
  const r = await fetch("https://httpbin.org/post", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: payload,
  });
  const body: any = await r.json().catch(() => ({}));
  const echoed = body?.data ?? "";
  check("echo 200", r.status === 200 && echoed === payload,
    `status=${r.status} ${Date.now() - t}ms ACAO=${r.headers.get("access-control-allow-origin")} payload-exact=${echoed === payload}`);
  check("classify 200", classify({ lastStatus: r.status, lastError: "" }).kind === "permanent",
    classify({ lastStatus: r.status, lastError: "" }).why);
}

// 2. Known-status endpoints -> classification + duplicate risk must match the desk stamps.
const cases: Array<[number, string, string]> = [
  [503, "retryable", "low"], [500, "retryable", "low"], [429, "retryable", "low"],
  [408, "retryable", "low"], [422, "permanent", "low"], [401, "permanent", "low"],
  [404, "permanent", "low"],
];
for (const [code, kind, risk] of cases) {
  const t = Date.now();
  const r = await fetch(`https://httpbin.org/status/${code}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: payload,
  });
  await r.text();
  const c = classify({ lastStatus: r.status, lastError: "" });
  const d = { ...samples()[0]!, lastStatus: r.status, lastError: "", state: "inbox" as const };
  const rr = duplicateRisk(d);
  check(`status ${code}`, r.status === code && c.kind === kind && rr.level === risk,
    `live=${r.status} ${Date.now() - t}ms classify=${c.kind} risk=${rr.level}`);
}

// 3. Redirect is NOT followed (app uses redirect:"manual") -> 3xx permanent, not "landed".
{
  const r = await fetch("https://httpbin.org/redirect-to?url=https://httpbin.org/post&status_code=302", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: payload, redirect: "manual",
  });
  await r.text();
  const c = classify({ lastStatus: r.status, lastError: "" });
  check("redirect 302 manual", r.status === 302 && c.kind === "permanent",
    `live=${r.status} classify=${c.kind} (${c.why})`);
}

// 4. Real timeout: slow endpoint + short abort -> outcome unknown, risk by dedupe id.
{
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 1000);
  let err = "";
  try {
    await fetch("https://httpbin.org/delay/4", { method: "POST", body: payload, signal: ctrl.signal });
  } catch (e: any) { err = e?.name === "AbortError" ? "timeout after 1s" : String(e); }
  clearTimeout(to);
  const c = classify({ lastStatus: null, lastError: err });
  const withId = duplicateRisk({ ...samples()[0]!, lastStatus: null, lastError: err, state: "inbox" });
  const noId = duplicateRisk({ ...samples()[2]!, lastStatus: null, lastError: err, state: "inbox" });
  check("timeout unknown", c.kind === "unknown" && withId.level === "elevated" && noId.level === "high",
    `err="${err}" classify=${c.kind} risk-with-event-id=${withId.level} risk-no-id=${noId.level}`);
}

// 5. Signature vectors: GitHub docs vector + fresh Stripe signature + rotation + stale.
{
  const gh = await verifyGitHub("Hello, World!",
    "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
    "It's a Secret to Everybody");
  check("github docs vector", gh, "verifyGitHub(Hello, World!) = " + gh);

  const secret = "whsec_live_proof_only";
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  const fresh = await verifyStripe(payload, `t=${t},v1=${v1}`, secret);
  const rotated = await verifyStripe(payload, `t=${t},v1=${"0".repeat(64)},v1=${v1}`, secret);
  const staleT = t - 3600;
  const staleV1 = createHmac("sha256", secret).update(`${staleT}.${payload}`).digest("hex");
  const stale = await verifyStripe(payload, `t=${staleT},v1=${staleV1}`, secret);
  const tampered = await verifyStripe(payload + " ", `t=${t},v1=${v1}`, secret);
  check("stripe fresh+rotation", fresh.ok && rotated.ok, `fresh=${fresh.ok} rotation=${rotated.ok}`);
  check("stripe stale+tampered rejected", !stale.ok && !tampered.ok,
    `stale=${stale.ok} (${stale.why}) tampered=${tampered.ok}`);
}

console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL LIVE CHECKS PASSED");
process.exit(failures ? 1 : 0);
