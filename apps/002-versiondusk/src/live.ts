// Live checks — real network calls, honest failure states, never invented dates.
import { EolCycle, SunsetHeaders, parseSunsetHeaders, eolSlugFor, eolHintFor, Tracked, EolOutcome, applyEolCheck } from './lib';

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

export interface EnrichAllSummary {
  items: Tracked[];
  checked: number;        // records a live fetch was attempted for
  dated: number; unpublished: number; alreadyEol: number;
  noCycle: number; noSource: number; failed: number; skipped: number;
  stopped: boolean;
}

export interface EnrichProgress { done: number; total: number; current: string }

/**
 * Enrich-all: bulk live EOL check for every active, non-sample record.
 * Requests are grouped by endoflife.date product (one fetch per product,
 * however many versions are tracked) and run sequentially with a polite
 * pause between fetches. A failed fetch marks its records unknown
 * (outcome 'failed', record untouched, lastChecked not faked) and the
 * run continues — it never crashes and never invents a date.
 */
export async function enrichAll(
  items: Tracked[],
  opts: {
    fetchFn?: (slug: string) => Promise<EolResult>;
    onProgress?: (p: EnrichProgress) => void;
    delayMs?: number;
    shouldStop?: () => boolean;
  } = {},
): Promise<EnrichAllSummary> {
  const fetchFn = opts.fetchFn ?? fetchEol;
  const delayMs = opts.delayMs ?? 250;
  const targets = items.filter(i => !i.sample && i.status !== 'done' && i.status !== 'ignored');
  const summary: EnrichAllSummary = {
    items: [...items], checked: 0, dated: 0, unpublished: 0, alreadyEol: 0,
    noCycle: 0, noSource: 0, failed: 0, skipped: items.length - targets.length, stopped: false,
  };
  const bySlug = new Map<string, Tracked[]>();
  for (const i of targets) {
    const slug = eolSlugFor(i.name);
    if (!slug) { summary.noSource++; continue; }
    bySlug.set(slug, [...(bySlug.get(slug) ?? []), i]);
  }
  const total = [...bySlug.values()].reduce((n, g) => n + g.length, 0);
  let done = 0;
  const tally = (o: EolOutcome) => {
    if (o === 'dated') summary.dated++;
    else if (o === 'unpublished') summary.unpublished++;
    else if (o === 'already-eol') summary.alreadyEol++;
    else if (o === 'no-cycle') summary.noCycle++;
  };
  let first = true;
  for (const [slug, group] of bySlug) {
    if (opts.shouldStop?.()) { summary.stopped = true; break; }
    if (!first && delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
    first = false;
    opts.onProgress?.({ done, total, current: group[0].name });
    summary.checked += group.length;
    try {
      const res = await fetchFn(slug);
      const byId = new Map<string, Tracked>();
      for (const item of group) {
        const applied = applyEolCheck(item, res.cycles, res.sourceUrl, res.checkedAt);
        byId.set(item.id, applied.item); tally(applied.outcome);
      }
      summary.items = summary.items.map(i => byId.get(i.id) ?? i);
    } catch {
      summary.failed += group.length; // unknown, not a crash and not "safe"
    }
    done += group.length;
    opts.onProgress?.({ done, total, current: group[0].name });
  }
  return summary;
}
