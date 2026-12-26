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
    expect(classify({ lastStatus: null, lastError: "socket hang up" }).kind).toBe("retryable");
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
    expect(parseImport("source,status\nStripe,abc").rows[0]!.lastStatus).toBeNull();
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
