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
    expect(parseImport('[{"source":"Stripe","type":"x","url":"https://a.b/h","payload":{"id":"e1"},"status":503}]').rows[0].lastStatus).toBe(503);
    const csv = parseImport('source,eventType,targetUrl,payload,status\nStripe,x,https://a.b/h,"{""id"":1}",500');
    expect(csv.rows[0].lastStatus).toBe(500);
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
