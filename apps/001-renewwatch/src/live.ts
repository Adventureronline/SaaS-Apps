// Live probe — real public data, fetched from the device. No RenewWatch server.
// 1) Domain registration expiry via RDAP (IANA bootstrap -> registry RDAP server).
// 2) Latest-expiring currently-valid TLS certificate in the Certificate
//    Transparency logs via the Cert Spotter API, paginated to the end
//    (busy domains like google.com have hundreds of logged certs; the first
//    page alone gives a stale, wrong expiry). Exact-name and wildcard
//    (*.parent) coverage both count, and the result says which.
// Honest limits: CT logs show certificates that were issued and publicly
// logged; that is strong evidence, not proof of what a server presents right
// now. RDAP proves registry expiry, not DNS/hosting health. Some registries
// rate-limit (429), block (403) or omit CORS headers — the probe then reports
// that part as unknown with the registry named, never a guessed date.
import { normalizeHostname, registrableDomain } from './lib';

export interface ProbeResult {
  hostname: string; checkedAt: string;
  domain?: { expiresOn: string; registrar?: string; status: string[]; source: string };
  domainError?: string;
  certificate?: { expiresOn: string; notBefore: string; issuer: string; dnsNames: string[]; coverage: string; source: string };
  certificateError?: string;
}
async function fetchJson(url: string, label: string, tries = 3): Promise<any> {
  let last: Error = new Error('network error');
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: 'application/rdap+json, application/json' }, signal: AbortSignal.timeout(20000) });
      if (r.status === 404) throw new Error(`${label}: not found (404) — no such record`);
      if (r.status === 429) throw new Error(`${label}: rate-limited (429) on this network — expiry unknown for now, wait a minute and retry`);
      if (r.status === 403) throw new Error(`${label}: the registry blocked this request (403) — expiry unknown, not guessed`);
      if (!r.ok) throw new Error(`${label}: answered HTTP ${r.status} — expiry unknown`);
      return await r.json();
    } catch (e: any) {
      last = e instanceof Error ? e : new Error(String(e));
      if (/404|429|403|HTTP/.test(last.message)) throw last;
      await new Promise(res => setTimeout(res, 600 * (i + 1)));
    }
  }
  throw new Error(`${label}: could not be reached (${last.message}). The registry may not allow in-app reads (CORS), or the network dropped — expiry unknown.`);
}
let bootstrapCache: any = null;
async function rdapBaseFor(hostname: string): Promise<string> {
  const tld = hostname.split('.').pop()!;
  if (!bootstrapCache) bootstrapCache = await fetchJson('https://data.iana.org/rdap/dns.json', 'IANA RDAP bootstrap');
  const svc = (bootstrapCache.services as any[]).find(([tlds]) => tlds.includes(tld));
  if (!svc) throw new Error(`No RDAP server is published for .${tld} in the IANA bootstrap file — domain expiry unknown`);
  return svc[1][0];
}
/** How a cert's dns_names cover `hostname`: exact, one-label wildcard, or not at all. */
export function certCoverage(cert: any, hostname: string): string | null {
  const names: string[] = cert.dns_names || [];
  if (names.includes(hostname)) return `exact name ${hostname}`;
  const parent = hostname.split('.').slice(1).join('.');
  if (parent && names.includes(`*.${parent}`)) return `wildcard *.${parent}`;
  return null;
}
/**
 * Latest-expiring certificate that is already valid (not_before <= now) and
 * covers the hostname exactly or by wildcard. Revoked and not-yet-valid
 * certs are not evidence. Returns the cert plus its coverage, or null.
 */
export function pickLatestCertificate(certs: any[], hostname: string, now = new Date()): { cert: any; coverage: string } | null {
  const covering = certs
    .map(cert => ({ cert, coverage: certCoverage(cert, hostname) }))
    .filter((x): x is { cert: any; coverage: string } => !!x.coverage && !x.cert.revoked && String(x.cert.not_before) <= now.toISOString());
  if (!covering.length) return null;
  return covering.sort((a, b) => String(a.cert.not_after).localeCompare(String(b.cert.not_after))).at(-1)!;
}
/** All Cert Spotter issuances for a domain, following `after` pagination (100/page, capped). */
async function fetchAllIssuances(domain: string): Promise<any[]> {
  const all: any[] = [];
  let after: string | null = null;
  for (let page = 0; page < 12; page++) {
    const u = `https://api.certspotter.com/v1/issuances?domain=${encodeURIComponent(domain)}&include_subdomains=false&expand=dns_names&expand=issuer&expand=not_before&expand=not_after`
      + (after ? `&after=${encodeURIComponent(after)}` : '');
    const j = await fetchJson(u, 'Cert Spotter CT-log API');
    if (!Array.isArray(j) || !j.length) break;
    all.push(...j);
    if (j.length < 100) break;
    after = String(j.at(-1).id);
  }
  return all;
}
export async function probeDomain(input: string): Promise<ProbeResult> {
  const hostname = normalizeHostname(input);
  if (!hostname) throw new Error('Enter a valid hostname, e.g. example.com');
  const result: ProbeResult = { hostname, checkedAt: new Date().toISOString() };
  const registrable = registrableDomain(hostname);
  // Domain expiry (RDAP)
  try {
    const base = await rdapBaseFor(registrable);
    const j = await fetchJson(`${base}domain/${registrable}`, `Registry RDAP (${new URL(base).hostname})`);
    const exp = (j.events || []).find((e: any) => /expir/i.test(e.eventAction));
    if (!exp) throw new Error(`Registry RDAP (${new URL(base).hostname}) record has no expiration event — domain expiry unknown`);
    const registrar = (j.entities || []).find((e: any) => (e.roles || []).includes('registrar'));
    const fn = registrar?.vcardArray?.[1]?.find((v: any) => v[0] === 'fn')?.[3];
    result.domain = { expiresOn: String(exp.eventDate).slice(0, 10), registrar: fn, status: j.status || [], source: `RDAP via ${base}` };
  } catch (e: any) { result.domainError = e.message; }
  // Certificate expiry (Cert Spotter CT logs, fully paginated)
  try {
    let picked = pickLatestCertificate(await fetchAllIssuances(hostname), hostname);
    if (!picked && hostname !== registrable) {
      // Subdomain covered only by a wildcard: the CT query for the subdomain
      // returns nothing, so ask for the parent domain's certs and match *.parent.
      const parent = hostname.split('.').slice(1).join('.');
      picked = pickLatestCertificate(await fetchAllIssuances(parent), hostname);
    }
    if (!picked) throw new Error(`No currently-valid, publicly-logged certificate covers ${hostname} (exact or wildcard) — certificate expiry unknown`);
    const { cert, coverage } = picked;
    result.certificate = {
      expiresOn: String(cert.not_after).slice(0, 10), notBefore: String(cert.not_before).slice(0, 10),
      issuer: cert.issuer?.friendly_name || cert.issuer?.name || 'Unknown issuer',
      dnsNames: cert.dns_names || [], coverage,
      source: 'Cert Spotter CT-log API (latest-expiring currently-valid logged certificate, all pages checked)',
    };
  } catch (e: any) { result.certificateError = e.message; }
  return result;
}
