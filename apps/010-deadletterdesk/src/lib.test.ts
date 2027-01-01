import { describe, it, expect } from "vitest";
import { classify, duplicateRisk, verifyGitHub, verifyStripe, parseImport, dedupeKey, guardTarget, toCsv, backoffSec, samples, type Delivery } from "./lib";
const base = (p: Partial<Delivery>): Delivery => ({ id: "1", source: "Stripe", eventType: "x", targetUrl: "https://example.com/hook", payload: "{}", headers: {}, lastStatus: 503, lastError: "", state: "inbox", attempts: [], createdAt: "2026-12-26T00:00:00Z", ...p });
describe("classify", () => {
  it("retryable 5xx/429, permanent 4xx, unknown timeout", () => {
    expect(classify({ lastStatus: 503, lastError: "" }).kind).toBe("retryable");
    expect(classify({ lastStatus: 429, lastError: "" }).kind).toBe("retryable");
    expect(classify({ lastStatus: 422, lastError: "" }).kind).toBe("permanent");
    expect(classify({ lastStatus: null, lastError: "timeout" }).kind).toBe("unknown");
    expect(classify({ lastStatus: 200, lastError: "" }).why).toMatch(/already landed/);
  });
});
describe("duplicate risk", () => {
  it("timeout no key = high, with event id = elevated, 503 = low", () => {
    expect(duplicateRisk(base({ lastStatus: null, lastError: "timeout", payload: "{}" })).level).toBe("high");
    expect(duplicateRisk(base({ lastStatus: null, lastError: "timeout", payload: '{"id":"evt_1"}' })).level).toBe("elevated");
    expect(duplicateRisk(base({})).level).toBe("low");
    expect(duplicateRisk(base({ state: "delivered" })).level).toBe("high");
  });
});
describe("signatures", () => {
  it("GitHub docs vector", async () => {
    expect(await verifyGitHub("Hello, World!", "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17", "It's a Secret to Everybody")).toBe(true);
    expect(await verifyGitHub("Hello, World!", "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17", "wrong")).toBe(false);
  });
  it("Stripe vector + stale timestamp", async () => {
    const h = "t=1700000000,v1=c89214b5b5da833daed6f0b8c5bb6bd58cea9022bd80ccc78230f3942d632925";
    expect((await verifyStripe('{"id":"evt_1"}', h, "whsec_test", 1700000100)).ok).toBe(true);
    expect((await verifyStripe('{"id":"evt_1"}', h, "whsec_test", 1700001000)).ok).toBe(false);
  });
});
describe("import/guards/export", () => {
  it("JSON + CSV import, dedupe", () => {
    expect(parseImport('[{"source":"Stripe","type":"x","url":"https://a.b/h","payload":{"id":"e1"},"status":503}]').rows[0]!.lastStatus).toBe(503);
    const csv = parseImport('source,eventType,targetUrl,payload,status\nStripe,x,https://a.b/h,"{""id"":1}",500');
    expect(csv.rows[0]!.lastStatus).toBe(500);
    expect(dedupeKey(base({}))).toBe(dedupeKey(base({})));
  });
  it("target guard blocks metadata/credentials", () => {
    expect(guardTarget("http://169.254.169.254/latest")).toMatch(/blocked/);
    expect(guardTarget("https://user:pass@example.com")).toMatch(/Credentials/);
    expect(guardTarget("https://httpbin.org/post")).toBeNull();
  });
  it("csv formula guard, backoff, samples labelled", () => {
    expect(toCsv([base({ source: "=cmd" })])).toContain("'=cmd");
    expect(backoffSec(1)).toBe(30); expect(backoffSec(10)).toBe(3600);
    expect(samples().every((s) => s.sample)).toBe(true);
  });
});

import { relativeTime, normalizeDeliveries, findIdempotencyKey, isLocalTarget, failedAttempts } from "./lib";
describe("advance pass", () => {
  it("classify 408/425 retryable, 3xx permanent, reset retryable", () => {
    expect(classify({ lastStatus: 408, lastError: "" }).kind).toBe("retryable");
    expect(classify({ lastStatus: 425, lastError: "" }).kind).toBe("retryable");
    expect(classify({ lastStatus: 302, lastError: "" }).kind).toBe("permanent");
    expect(classify({ lastStatus: 302, lastError: "" }).why).toMatch(/redirect/);
    expect(classify({ lastStatus: null, lastError: "socket hang up" }).kind).toBe("unknown"); // may have landed
    expect(classify({ lastStatus: null, lastError: "connection timeout" }).kind).toBe("unknown");
  });
  it("dedupe id from delivery headers and numeric payload id", () => {
    expect(findIdempotencyKey({ headers: { "X-GitHub-Delivery": "abc-123" }, payload: "{}" })).toBe("abc-123");
    expect(findIdempotencyKey({ headers: { "X-Shopify-Webhook-Id": "w-1" }, payload: "{}" })).toBe("w-1");
    expect(findIdempotencyKey({ headers: {}, payload: '{"id":6123456789012}' })).toBe("6123456789012");
    expect(duplicateRisk(base({ lastStatus: null, lastError: "timeout", headers: { "X-GitHub-Delivery": "d1" }, payload: "{}" })).level).toBe("elevated");
  });
  it("stripe rotation: any v1 matches", async () => {
    const good = "c89214b5b5da833daed6f0b8c5bb6bd58cea9022bd80ccc78230f3942d632925";
    const h = `t=1700000000,v1=${"0".repeat(64)},v1=${good}`;
    expect((await verifyStripe('{"id":"evt_1"}', h, "whsec_test", 1700000100)).ok).toBe(true);
    const h2 = `t=1700000000,v1=${good},v1=${"0".repeat(64)}`;
    expect((await verifyStripe('{"id":"evt_1"}', h2, "whsec_test", 1700000100)).ok).toBe(true);
  });
  it("guards: metadata variants blocked, local detection", () => {
    expect(guardTarget("http://100.100.100.200/")).toMatch(/blocked/);
    expect(guardTarget("http://[fd00:ec2::254]/")).toMatch(/blocked/);
    expect(guardTarget("http://[::ffff:169.254.169.254]/")).toMatch(/blocked/);
    expect(guardTarget("http://0.0.0.0:8000/")).toMatch(/blocked/);
    expect(isLocalTarget("http://[::1]:9000/hook")).toBe(true);
    expect(isLocalTarget("http://printer.local/hook")).toBe(true);
    expect(isLocalTarget("https://httpbin.org/post")).toBe(false);
  });
  it("import junk rows and bad status do not crash", () => {
    expect(parseImport("[null, 42]").error).toMatch(/no delivery/);
    expect(parseImport('[{"url":"https://a.b/h","payload":"{}","status":9999}]').rows[0]!.lastStatus).toBeNull();
    expect(parseImport("source,targetUrl,status\nStripe,https://a.b/h,abc").rows[0]!.lastStatus).toBeNull();
    const noTarget = parseImport("source,status\nStripe,abc"); // no target/payload = bad row, skipped+counted
    expect(noTarget.rows.length).toBe(0); expect(noTarget.skipped).toBe(1);
    expect(parseImport('[{"url":"https://a.b/h","payload":"{}","headers":{"X-N":7}}]').rows[0]!.headers!["X-N"]).toBe("7");
  });
  it("samples are realistic, relative, and cover every stamp", () => {
    const now = Date.parse("2026-12-26T15:00:00Z");
    const s = samples(now);
    expect(s.length).toBe(6);
    expect(s.every((x) => x.sample)).toBe(true);
    // relative: newest minutes old, oldest hours — never all 'now'
    const ages = s.map((x) => (now - Date.parse(x.createdAt)) / 60000);
    expect(Math.min(...ages)).toBeLessThan(10);
    expect(Math.max(...ages)).toBeGreaterThan(120);
    expect(new Set(s.map((x) => classify(x).kind))).toEqual(new Set(["retryable", "unknown", "permanent"]));
    expect(s.some((x) => duplicateRisk(x).level === "high" && x.state !== "delivered")).toBe(true);
    expect(s.some((x) => duplicateRisk(x).level === "elevated")).toBe(true);
    expect(s.some((x) => x.state === "delivered")).toBe(true);
    expect(s.every((x) => x.attempts.length >= 1)).toBe(true);
    expect(s[0]!.payload).toContain("payment_intent.succeeded");
  });
  it("relativeTime, normalize, failedAttempts", () => {
    const now = Date.parse("2026-12-26T15:00:00Z");
    expect(relativeTime("2026-12-26T14:55:00Z", now)).toBe("5m ago");
    expect(relativeTime("2026-12-26T12:00:00Z", now)).toBe("3h ago");
    expect(normalizeDeliveries("junk")).toEqual([]);
    expect(normalizeDeliveries([{ targetUrl: "https://a.b", payload: "{}", state: "bogus", lastStatus: 9999 }])[0].state).toBe("inbox");
    expect(normalizeDeliveries([{ targetUrl: "https://a.b", payload: "{}", lastStatus: 9999 }])[0].lastStatus).toBeNull();
    expect(failedAttempts(base({ attempts: [
      { at: "x", status: 503, latencyMs: 1, note: "" },
      { at: "x", status: 200, latencyMs: 1, note: "" },
      { at: "x", status: null, latencyMs: 1, note: "" },
    ] }))).toBe(2);
  });
});

import { verifyShopify, verifySlack, verifyTwilio, redactPayload, redactDelivery, exportRedacted,
  makeBackup, parseBackup, mergeDeliveries, updateDelivery, deskCounts, stateAfterReplay,
  isFailedAttempt, APP_VERSION } from "./lib";

describe("advance 0.3.0: new signature schemes (inverse/tamper must FAIL)", () => {
  it("Shopify base64 HMAC-SHA256 of raw body", async () => {
    const body = '{"id":6123456789012,"total_price":"2499.00"}';
    const good = "0ZzZ1imeFud+HJ4u56LMvGoIo/DBnOTOuaBlFB9HO9c=";
    expect((await verifyShopify(body, good, "shpss_test_secret")).ok).toBe(true);
    expect((await verifyShopify(body.replace("2499", "1"), good, "shpss_test_secret")).ok).toBe(false); // tampered
    expect((await verifyShopify(body, good, "wrong_secret")).ok).toBe(false);
    expect((await verifyShopify(body, "", "shpss_test_secret")).ok).toBe(false);
    expect((await verifyShopify(body, good, "")).ok).toBe(false);
  });
  it("Slack v0 HMAC + timestamp tolerance", async () => {
    const body = "token=abc&team_id=T1&text=hello";
    const good = "v0=8742ea033c26ae2d415ca1b60fa24820c54380aba9e1c8caa1fedd4e27e66490";
    expect((await verifySlack(body, good, "1700000000", "slack_signing_secret", 1700000100)).ok).toBe(true);
    expect((await verifySlack(body + "&text=pwned", good, "1700000000", "slack_signing_secret", 1700000100)).ok).toBe(false);
    expect((await verifySlack(body, good, "1700000000", "wrong", 1700000100)).ok).toBe(false);
    const stale = await verifySlack(body, good, "1700000000", "slack_signing_secret", 1700001000);
    expect(stale.ok).toBe(false); expect(stale.why).toMatch(/window/);
    expect((await verifySlack(body, good, "not-a-time", "slack_signing_secret", 1700000100)).ok).toBe(false);
    // signature computed for a different timestamp must not validate
    expect((await verifySlack(body, good, "1700000060", "slack_signing_secret", 1700000100)).ok).toBe(false);
  });
  it("Twilio HMAC-SHA1 over URL + sorted params", async () => {
    const url = "https://example.com/twilio/hook";
    const params = { MessageSid: "SM123", MessageStatus: "delivered", To: "+919876543210", From: "+14155552671" };
    const good = "HiBIgBNySNS3AZWpX0S34yr8lF8=";
    expect((await verifyTwilio(url, params, good, "twilio_auth_token_test")).ok).toBe(true);
    // form-encoded string, params in any order, sorts the same
    expect((await verifyTwilio(url, "To=%2B919876543210&From=%2B14155552671&MessageStatus=delivered&MessageSid=SM123", good, "twilio_auth_token_test")).ok).toBe(true);
    expect((await verifyTwilio(url, { ...params, MessageStatus: "failed" }, good, "twilio_auth_token_test")).ok).toBe(false); // tampered
    expect((await verifyTwilio("https://example.com/other", params, good, "twilio_auth_token_test")).ok).toBe(false); // wrong URL
    expect((await verifyTwilio(url, params, good, "wrong_token")).ok).toBe(false);
    expect((await verifyTwilio("", params, good, "twilio_auth_token_test")).ok).toBe(false);
  });
});

describe("advance 0.3.0: import presets", () => {
  const now = new Date("2027-01-01T00:00:00Z");
  it("Stripe event + list wrapper; no invented target/status", () => {
    const evt = { id: "evt_1Q8x", object: "event", type: "payment_intent.succeeded", created: 1735000000,
      data: { object: { id: "pi_1", amount: 12999 } } };
    const one = parseImport(JSON.stringify(evt), now);
    expect(one.preset).toBe("Stripe"); expect(one.rows[0]!.source).toBe("Stripe");
    expect(one.rows[0]!.eventType).toBe("payment_intent.succeeded");
    expect(one.rows[0]!.targetUrl).toBe(""); // export omits it — never invented
    expect(one.rows[0]!.lastStatus).toBeNull(); // unknown, not 0/failed
    expect(one.rows[0]!.provenance).toMatch(/Stripe/);
    expect(one.rows[0]!.checkedAt).toBe(now.toISOString());
    const list = parseImport(JSON.stringify({ object: "list", data: [evt, { ...evt, id: "evt_2", type: "invoice.paid" }, null, 42] }), now);
    expect(list.preset).toBe("Stripe"); expect(list.rows.length).toBe(2); expect(list.skipped).toBe(2);
  });
  it("GitHub delivery export; API url is never the replay target", () => {
    const gh = [{ id: 123, guid: "8f14e45f-ea0d", delivered_at: "2026-12-31T10:00:00Z", redelivery: false,
      status: "FAILED", status_code: 503, event: "push", url: "https://api.github.com/repos/a/b/hooks/1/deliveries/123",
      request: { headers: { "X-GitHub-Event": "push", "Content-Type": "application/json" }, payload: { ref: "refs/heads/main" } },
      response: { status: "Service Unavailable", payload: "boom" } },
      { id: 124, guid: "bad-row", event: "push", status_code: 500 }]; // no payload -> bad row
    const r = parseImport(JSON.stringify(gh), now);
    expect(r.preset).toBe("GitHub"); expect(r.rows.length).toBe(1); expect(r.skipped).toBe(1);
    expect(r.rows[0]!.targetUrl).toBe("");
    expect(r.rows[0]!.targetUrl).not.toContain("api.github.com");
    expect(r.rows[0]!.lastStatus).toBe(503);
    expect(r.rows[0]!.headers!["X-GitHub-Delivery"]).toBe("8f14e45f-ea0d");
    expect(r.rows[0]!.attempts![0]!.status).toBe(503);
  });
  it("Svix attempts + messages; bad rows skipped and counted", () => {
    const attempts = [
      { id: "att_1", msgId: "msg_1", endpointId: "ep_1", url: "https://example.com/hook",
        responseStatusCode: 500, status: "Fail", timestamp: "2026-12-31T09:00:00Z",
        eventType: "invoice.paid", payload: { id: "inv_1", total: 4999 } },
      { id: "att_2", msgId: "msg_2", endpointId: "ep_1", url: "https://example.com/hook",
        responseStatusCode: 302, status: "Fail", timestamp: "2026-12-31T09:05:00Z", eventType: "invoice.paid" }, // no payload
    ];
    const r = parseImport(JSON.stringify(attempts), now);
    expect(r.preset).toBe("Svix"); expect(r.rows.length).toBe(1); expect(r.skipped).toBe(1);
    expect(r.rows[0]!.targetUrl).toBe("https://example.com/hook");
    expect(r.rows[0]!.headers!["svix-id"]).toBe("msg_1");
    const msg = parseImport(JSON.stringify({ id: "msg_9", eventType: "user.created",
      payload: { id: "usr_1" }, channels: [], createdAt: "2026-12-31T08:00:00Z",
      attempts: [{ responseStatusCode: 429, status: "Fail", timestamp: "2026-12-31T08:01:00Z" }] }), now);
    expect(msg.preset).toBe("Svix"); expect(msg.rows[0]!.lastStatus).toBe(429);
    expect(msg.rows[0]!.attempts!.length).toBe(1);
  });
  it("re-import dedupes; generic junk counted", () => {
    const text = JSON.stringify([{ source: "Stripe", type: "x", url: "https://a.b/h", payload: { id: "e1" }, status: 503 }, {}, null]);
    const first = parseImport(text, now);
    expect(first.skipped).toBe(2);
    const merged = mergeDeliveries([], first.rows);
    expect(merged.added).toBe(1);
    const again = mergeDeliveries(merged.items, parseImport(text, now).rows);
    expect(again.added).toBe(0); expect(again.skippedDuplicates).toBe(1);
    expect(again.items.length).toBe(1);
  });
});

describe("advance 0.3.0: redaction before export/share", () => {
  const secretParcel = base({
    targetUrl: "https://example.com/hook?api_key=supersecretvalue1&ok=1",
    payload: JSON.stringify({ id: "evt_1", api_key: "supersecretvalue1", nested: { password: "hunter2secret", note: "key is sk_live_abcdefgh12345678" },
      authorization: "Bearer abcdefgh12345678", amount: 4999 }),
    headers: { Authorization: "Bearer abcdefgh12345678", "Stripe-Signature": "t=1,v1=deadbeefcafe", "X-Custom": "visible" },
    lastError: "failed with token=supersecretvalue1",
    attempts: [{ at: "x", status: 500, latencyMs: 1, note: "resp whsec_abcdefgh12345678" }],
  });
  it("secrets do not appear in share export, CSV, or redacted payload", () => {
    for (const out of [exportRedacted([secretParcel]), toCsv([secretParcel]), redactPayload(secretParcel.payload),
      JSON.stringify(redactDelivery(secretParcel))]) {
      expect(out).not.toContain("supersecretvalue1");
      expect(out).not.toContain("hunter2secret");
      expect(out).not.toContain("sk_live_abcdefgh12345678");
      expect(out).not.toContain("abcdefgh12345678");
      expect(out).not.toContain("deadbeefcafe");
      expect(out).not.toContain("whsec_abcdefgh12345678");
    }
    const parsed = JSON.parse(exportRedacted([secretParcel]));
    expect(parsed.redacted).toBe(true); expect(parsed.version).toBe(APP_VERSION);
    expect(parsed.deliveries[0].headers["X-Custom"]).toBe("visible"); // non-secret survives
    expect(JSON.parse(parsed.deliveries[0].payload).amount).toBe(4999);
    expect(parsed.deliveries[0].sample).toBe(false);
  });
  it("form-encoded payload secrets masked, normal fields kept", () => {
    const out = redactPayload("MessageSid=SM1&api_key=supersecretvalue1&token=abc123secret&Body=hello");
    expect(out).toContain("MessageSid=SM1"); expect(out).toContain("Body=hello");
    expect(out).not.toContain("supersecretvalue1"); expect(out).not.toContain("abc123secret");
  });
  it("sample labelled in CSV and export, never counted in totals", () => {
    const s = samples();
    expect(toCsv(s)).toContain("SAMPLE");
    expect(JSON.parse(exportRedacted(s)).deliveries.every((d: any) => d.sample === true)).toBe(true);
    const counts = deskCounts(s);
    expect(counts.real).toBe(0); expect(counts.inbox).toBe(0); expect(counts.delivered).toBe(0);
    expect(counts.samples).toBe(s.length);
  });
});

describe("advance 0.3.0: replay honesty", () => {
  it("3xx attempts count toward dead-letter threshold (boundary)", () => {
    const att = (status: number | null) => ({ at: "x", status, latencyMs: 1, note: "" });
    expect(isFailedAttempt(302)).toBe(true);
    expect(isFailedAttempt(200)).toBe(false);
    expect(failedAttempts(base({ attempts: [att(302), att(302), att(200), att(null)] }))).toBe(3);
    const four302 = base({ attempts: [att(302), att(302), att(302), att(302)] });
    expect(stateAfterReplay(four302, 302)).toBe("dead-letter"); // 5th failed attempt shelves it
    const three302 = base({ attempts: [att(302), att(302), att(302)] });
    expect(stateAfterReplay(three302, 302)).toBe("ready");
    expect(stateAfterReplay(four302, 200)).toBe("delivered");
    expect(stateAfterReplay(base({ attempts: [] }), 302)).toBe("ready");
  });
  it("network error = unknown, duplicate risk never low", () => {
    for (const err of ["NetworkError when attempting to fetch resource", "fetch failed", "connection reset", "CORS blocked", "socket hang up"]) {
      expect(classify({ lastStatus: null, lastError: err }).kind).toBe("unknown");
      expect(duplicateRisk(base({ lastStatus: null, lastError: err, payload: "{}" })).level).toBe("high");
      expect(duplicateRisk(base({ lastStatus: null, lastError: err, payload: '{"id":"evt_1"}' })).level).toBe("elevated");
    }
  });
  it("unsafe target schemes blocked", () => {
    expect(guardTarget("javascript:alert(1)")).toMatch(/http/);
    expect(guardTarget("data:text/html;base64,PHNjcmlwdD4=")).toMatch(/http/);
    expect(guardTarget("file:///etc/passwd")).toMatch(/http/);
  });
});

describe("advance 0.3.0: sample purge, edit-in-place, backup round-trip", () => {
  it("first real import/add auto-clears SAMPLE; later samples stay", () => {
    const desk = samples();
    const real = { source: "Stripe", eventType: "x", targetUrl: "https://a.b/h", payload: '{"id":"e1"}', lastStatus: 503 };
    const r = mergeDeliveries(desk, [real]);
    expect(r.added).toBe(1); expect(r.purgedSamples).toBe(desk.length);
    expect(r.items.length).toBe(1); expect(r.items[0]!.sample).toBeFalsy();
    // samples loaded alongside real parcels are not purged by the next real add
    const withSamples = mergeDeliveries(r.items, samples()).items;
    const r2 = mergeDeliveries(withSamples, [{ ...real, payload: '{"id":"e2"}' }]);
    expect(r2.purgedSamples).toBe(0);
    expect(r2.items.some((d) => d.sample)).toBe(true);
    // adding only samples to a samples desk purges nothing
    expect(mergeDeliveries(desk, samples()).purgedSamples).toBe(0);
  });
  it("edit-in-place preserves identity/attempts/provenance", () => {
    const d = base({ id: "keep-me", provenance: "GitHub delivery export import", targetUrl: "",
      attempts: [{ at: "x", status: 503, latencyMs: 1, note: "orig" }] });
    const out = updateDelivery([d], "keep-me",
      { targetUrl: "https://example.com/hook", lastStatus: 503 }, "2027-01-01T01:00:00Z");
    expect(out[0]!.id).toBe("keep-me");
    expect(out[0]!.targetUrl).toBe("https://example.com/hook");
    expect(out[0]!.attempts.length).toBe(1);
    expect(out[0]!.provenance).toBe("GitHub delivery export import");
    expect(out[0]!.checkedAt).toBe("2027-01-01T01:00:00Z");
    expect(updateDelivery([d], "other", { targetUrl: "https://x.y" })[0]!.targetUrl).toBe("");
  });
  it("backup restore round-trip; samples excluded; junk rejected", () => {
    const real = base({ id: "r1", provenance: "Stripe delivery export import", checkedAt: "2027-01-01T00:00:00Z",
      attempts: [{ at: "2027-01-01T00:00:00Z", status: 302, latencyMs: 5, note: "redirect" }] });
    const backup = makeBackup([real, ...samples()], new Date("2027-01-01T02:00:00Z"));
    expect(JSON.parse(backup).deliveries.length).toBe(1); // samples excluded
    const restored = parseBackup(backup);
    expect(restored.error).toBeUndefined();
    expect(restored.items).toEqual([{ ...real, sample: false }]);
    // legacy bare-array backup still restores; duplicates/bad rows counted
    const legacy = parseBackup(JSON.stringify([real, real, { junk: true }]));
    expect(legacy.items.length).toBe(1); expect(legacy.skipped).toBe(2);
    expect(parseBackup("not json").error).toMatch(/not valid JSON/);
    expect(parseBackup('{"nope":1}').error).toMatch(/no deliveries/);
  });
});
