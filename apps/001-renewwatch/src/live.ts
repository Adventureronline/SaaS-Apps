// Live probe — real public data, fetched from the device. No RenewWatch server.
// 1) Domain registration expiry via RDAP (IANA bootstrap -> registry RDAP server).
// 2) Latest publicly-logged TLS certificate via Cert Spotter CT-log API.
// Honest limits: CT logs show certificates that were issued and publicly logged;
// that is strong evidence, not proof of what a server presents right now.
// RDAP proves registry expiry, not DNS/hosting health. Some registries do not
// send CORS headers, so their RDAP answer may be unreadable from an app webview.
import { normalizeHostname } from './lib';

export interface ProbeResult {
  hostname: string; checkedAt: string;
  domain?: { expiresOn: string; registrar?: string; status: string[]; source: string };
  domainError?: string;
  certificate?: { expiresOn: string; notBefore: string; issuer: string; dnsNames: string[]; source: string };
  certificateError?: string;
}
async function fetchJson(url: string, tries = 3): Promise<any> {
  let last: Error = new Error('network error');
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/rdap+json, application/json' }, signal: AbortSignal.timeout(20000) });
      if (r.status === 404) throw new Error('Not found in the registry / CT logs (404)');
      if (r.status === 429) throw new Error('Rate-limited by the public API (429) — wait a minute and retry');
      if (!r.ok) throw new Error(`Public API answered HTTP ${r.status}`);
      return await r.json();
    } catch (e: any) {
      last = e instanceof Error ? e : new Error(String(e));
      if (/404|429/.test(last.message)) throw last;
      await new Promise(res => setTimeout(res, 600 * (i + 1)));
    }
  }
  throw new Error(`Could not reach the public API (${last.message}). This registry may not allow in-app reads (CORS), or the network dropped.`);
}
let bootstrapCache: any = null;
async function rdapBaseFor(hostname: string): Promise<string> {
  const tld = hostname.split('.').pop()!;
  if (!bootstrapCache) bootstrapCache = await fetchJson('https://data.iana.org/rdap/dns.json');
  const svc = (bootstrapCache.services as any[]).find(([tlds]) => tlds.includes(tld));
  if (!svc) throw new Error(`No RDAP server is published for .${tld} in the IANA bootstrap file`);
  return svc[1][0];
}
export async function probeDomain(input: string): Promise<ProbeResult> {
  const hostname = normalizeHostname(input);
  if (!hostname) throw new Error('Enter a valid hostname, e.g. example.com');
  const result: ProbeResult = { hostname, checkedAt: new Date().toISOString() };
  const registrable = hostname.split('.').slice(-2).join('.');
  // Domain expiry (RDAP)
  try {
    const base = await rdapBaseFor(registrable);
    const j = await fetchJson(`${base}domain/${registrable}`);
    const exp = (j.events || []).find((e: any) => /expir/i.test(e.eventAction));
    if (!exp) throw new Error('Registry RDAP record has no expiration event');
    const registrar = (j.entities || []).find((e: any) => (e.roles || []).includes('registrar'));
    const fn = registrar?.vcardArray?.[1]?.find((v: any) => v[0] === 'fn')?.[3];
    result.domain = { expiresOn: String(exp.eventDate).slice(0, 10), registrar: fn, status: j.status || [], source: `RDAP via ${base}` };
  } catch (e: any) { result.domainError = e.message; }
  // Certificate expiry (Cert Spotter CT logs)
  try {
    const u = `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(hostname)}&include_subdomains=false&expand=dns_names&expand=issuer&expand=not_before&expand=not_after`;
    const j = await fetchJson(u);
    const exact = (j as any[]).filter(c => (c.dns_names || []).includes(hostname) && !c.revoked);
    if (!exact.length) throw new Error('No publicly-logged certificate found for this exact hostname');
    const latest = exact.sort((a, b) => String(a.not_after).localeCompare(String(b.not_after))).at(-1);
    result.certificate = {
      expiresOn: String(latest.not_after).slice(0, 10), notBefore: String(latest.not_before).slice(0, 10),
      issuer: latest.issuer?.friendly_name || latest.issuer?.name || 'Unknown issuer',
      dnsNames: latest.dns_names || [], source: 'Cert Spotter CT-log API (latest publicly-logged certificate)',
    };
  } catch (e: any) { result.certificateError = e.message; }
  return result;
}
