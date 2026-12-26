// Live checks — real network calls, honest failure states, never invented dates.
import { EolCycle, SunsetHeaders, parseSunsetHeaders, eolSlugFor, eolHintFor } from './lib';

export interface EolResult {
  product: string;
  cycles: EolCycle[];
  sourceUrl: string;
  checkedAt: string;
}

/** Fetch lifecycle data from endoflife.date (public API, CORS-open, no key). */
export async function fetchEol(product: string): Promise<EolResult> {
  // Accept friendly names ("Node.js", "React") as well as raw slugs ("nodejs").
  const slug = eolSlugFor(product) ?? product.trim().toLowerCase().replace(/\s+/g, '-');
  if (!slug) throw new Error('Type a product first — e.g. nodejs, python, react, postgresql.');
  const hint = eolHintFor(product);
  if (hint && !eolSlugFor(product)) throw new Error(hint);
  const url = `https://endoflife.date/api/${encodeURIComponent(slug)}.json`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) throw new Error(`endoflife.date has no product "${slug}". Try a slug like nodejs, python, react, postgresql.`);
  if (!res.ok) throw new Error(`endoflife.date returned HTTP ${res.status}.`);
  const data = await res.json();
  if (!Array.isArray(data)) throw new Error('Unexpected response from endoflife.date.');
  return { product: slug, cycles: data as EolCycle[], sourceUrl: `https://endoflife.date/${slug}`, checkedAt: new Date().toISOString() };
}

export interface ProbeResult {
  url: string;
  status: number | null;
  headers: SunsetHeaders;
  checkedAt: string;
  note: string;
}

/**
 * Probe a real API URL for Deprecation (RFC 9745) / Sunset (RFC 8594) / Link headers.
 * Honest limits: browsers only expose headers the server allows via CORS
 * (Access-Control-Expose-Headers), and many APIs send no such headers at all.
 * A blocked or empty result is reported as exactly that — never guessed.
 */
export async function probeSunsetHeaders(rawUrl: string): Promise<ProbeResult> {
  let url = rawUrl.trim();
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('That is not a valid URL. Paste a full API address, e.g. https://api.example.com/v1/things.'); }
  if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname.includes('.')) {
    throw new Error('Probe an http(s) API URL with a real hostname, e.g. https://api.example.com/v1/things.');
  }
  url = parsed.toString();
  const checkedAt = new Date().toISOString();
  let res: Response;
  try {
    res = await fetch(url, { method: 'GET', redirect: 'follow' });
  } catch {
    throw new Error('Request blocked or unreachable. The server may not allow cross-origin browser requests (CORS), or the URL is wrong/offline. No headers could be read — nothing was guessed.');
  }
  const headers = parseSunsetHeaders({
    deprecation: res.headers.get('deprecation'),
    sunset: res.headers.get('sunset'),
    link: res.headers.get('link'),
  });
  const found = headers.deprecation || headers.sunset;
  return {
    url, status: res.status, headers, checkedAt,
    note: found
      ? 'Deprecation/Sunset signal found in the live response headers.'
      : 'No Deprecation or Sunset header was visible in this response. The API may not send them, or CORS may hide them from browsers (Access-Control-Expose-Headers). This does not prove the API is safe from deprecation.',
  };
}
