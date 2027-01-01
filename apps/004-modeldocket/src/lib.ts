// ModelDocket core logic — pure and tested. Network (Hugging Face lookup)
// lives in App.tsx; response parsing lives here so it can be unit-tested
// against the real API response shape.

export type DataSensitivity = 'public' | 'internal' | 'confidential' | 'personal' | 'sensitive';
export type Autonomy = 'assistive' | 'supervised' | 'autonomous';
export type ApprovalStatus = 'proposed' | 'approved' | 'conditional' | 'rejected' | 'retired';
export type Deployment = 'api' | 'self-hosted' | 'embedded' | 'unknown';

export interface HistoryEvent { at: string; actor: string; action: string; note?: string }

export interface ModelEntry {
  id: string; name: string; provider: string; version: string; hfId: string;
  owner: string; purpose: string; dataSensitivity: DataSensitivity; autonomy: Autonomy;
  humanOversight: string; approvalStatus: ApprovalStatus; approver: string;
  /** false = approval came from an import and nobody here has verified it. */
  approvalVerified?: boolean;
  licence: string; deployment: Deployment; reviewDate: string; sourceUrl: string;
  lastModified: string; downloads: number | null; downloadsAllTime?: number | null; likes: number | null;
  pipelineTag: string; notes: string; sample?: boolean;
  /** Provider deprecation / end-of-life date (YYYY-MM-DD), '' = none known. */
  deprecationDate: string;
  gated?: boolean;
  /** OpenRouter model id (e.g. openai/gpt-4o), '' = not an OpenRouter model. */
  providerModelId: string;
  /** Live pricing, USD per 1M tokens; null = unknown (never shown as 0). */
  pricePromptPer1M: number | null; priceCompletionPer1M: number | null;
  priceSource: string; priceCheckedAt: string;
  /** Last live re-check (HF/OpenRouter) and what changed since the one before. */
  liveCheckedAt: string; checkDiff: string[]; liveCheckError: string;
  history: HistoryEvent[]; createdAt: string; updatedAt: string;
}

/** Local calendar date (not UTC — review countdowns are local). */
export const todayISO = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function isValidISODate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return false;
  const [, y, mo, da] = m.map(Number) as unknown as number[];
  const dt = new Date(Date.UTC(y, mo - 1, da));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === da;
}
export function daysBetween(fromISO: string, toISO: string): number | null {
  if (!isValidISODate(fromISO) || !isValidISODate(toISO)) return null;
  return Math.round((Date.parse(toISO + 'T00:00:00Z') - Date.parse(fromISO + 'T00:00:00Z')) / 86400000);
}
export const daysUntil = (iso: string, fromISO = todayISO()) => daysBetween(fromISO, iso);
export function reviewText(m: Pick<ModelEntry, 'reviewDate'>, fromISO = todayISO()): string {
  if (!m.reviewDate) return 'no review date';
  const d = daysUntil(m.reviewDate, fromISO);
  if (d === null) return 'invalid review date';
  if (d < 0) return `review overdue ${-d}d`;
  if (d === 0) return 'review due today';
  return `review in ${d}d`;
}

const DATA_W: Record<DataSensitivity, number> = { public: 0, internal: 1, confidential: 2, personal: 3, sensitive: 4 };
const AUTO_W: Record<Autonomy, number> = { assistive: 0, supervised: 1, autonomous: 2 };
const HIGH_RISK_USE = /\b(hiring|recruit\w*|candidate (screening|ranking|scoring)|cv screening|resume screening|credit|loan|lending|insurance (underwriting|pricing|claims?)|health\w*|medical|clinical|diagnos\w*|patient|triage|biometric\w*|facial recognition|emotion recognition|surveillance|benefits eligibility|law enforcement)\b/i;
export const isHighRiskUse = (purpose: string) => HIGH_RISK_USE.test(purpose || '');

export type RiskTier = 'low' | 'moderate' | 'high' | 'critical';
export function riskTier(m: Pick<ModelEntry, 'purpose' | 'dataSensitivity' | 'autonomy'>): RiskTier {
  const score = (DATA_W[m.dataSensitivity] ?? 1) + (AUTO_W[m.autonomy] ?? 1) + (isHighRiskUse(m.purpose) ? 3 : 0);
  if (score >= 7) return 'critical';
  if (score >= 5) return 'high';
  if (score >= 3) return 'moderate';
  return 'low';
}
export const TIER_ORDER: Record<RiskTier, number> = { critical: 0, high: 1, moderate: 2, low: 3 };

export type LicenceClass = 'permissive' | 'copyleft' | 'non-commercial' | 'proprietary' | 'restrictive' | 'unknown';
const NON_COMMERCIAL = /(^|[-_ /])(nc|noncommercial|non-commercial)([-_ /0-9.]|$)|research-only/;
const COPYLEFT = /(^|[-_ /])(a?gpl|lgpl|mpl|epl|eupl|cddl)([-_ /0-9.]|$)|cc-by-sa|share-?alike/;
const PROPRIETARY = /(^|[-_ /])(proprietary|llama|gemma)([-_ /0-9.]|$)|(^|[-_ /])commercial([-_ /0-9.]|$)/;
const RESTRICTIVE = /(^|[-_ /])(nd|no-derivatives|openrail)/;
const PERMISSIVE = /^(apache|mit|bsd|isc|cc0|cc-by($|-)|unlicense|zlib|python|postgresql|ofl|artistic|boost|bsl)/;
/**
 * Licence classes are distinct on purpose: copyleft (GPL/MPL/CC-BY-SA) allows
 * commercial use with share-alike obligations — it is NOT non-commercial and
 * NOT proprietary. Order matters for dual/compound names: the most limiting
 * obligation wins (CC-BY-NC-SA is non-commercial first).
 */
export function licenceClass(licence: string): LicenceClass {
  const l = (licence || '').trim().toLowerCase();
  if (!l || ['unknown', 'other', 'none', 'custom', 'n/a'].includes(l)) return 'unknown';
  if (NON_COMMERCIAL.test(l)) return 'non-commercial';
  if (COPYLEFT.test(l)) return 'copyleft';
  if (PROPRIETARY.test(l)) return 'proprietary';
  if (RESTRICTIVE.test(l)) return 'restrictive';
  if (PERMISSIVE.test(l)) return 'permissive';
  return 'unknown'; // unrecognised licence names are not assumed permissive
}

export interface LintFlag { rule: string; severity: 'critical' | 'high' | 'medium' | 'low'; message: string }
export function lintModel(m: ModelEntry, all: ModelEntry[], fromISO = todayISO()): LintFlag[] {
  const flags: LintFlag[] = [];
  if (m.approvalStatus === 'retired' || m.approvalStatus === 'rejected') return flags;
  const add = (rule: string, severity: LintFlag['severity'], message: string) => flags.push({ rule, severity, message });
  if (!m.owner.trim()) add('no-owner', 'high', 'No owner — nobody accountable for this model.');
  if (!m.purpose.trim()) add('no-purpose', 'low', 'Purpose / use case not recorded.');
  const approved = m.approvalStatus === 'approved' || m.approvalStatus === 'conditional';
  if (!approved && (DATA_W[m.dataSensitivity] ?? 0) >= 2)
    add('unapproved-sensitive-data', 'critical', `${m.approvalStatus} model touching ${m.dataSensitivity} data without approval.`);
  if (approved && !m.approver.trim()) add('no-approver', 'medium', 'Marked approved but no approver recorded.');
  if (approved && m.approvalVerified === false)
    add('approval-unverified', 'medium', 'Approval came from an import and has not been verified here.');
  if (!m.reviewDate) add('no-review-date', 'medium', 'No review date set.');
  else if (!isValidISODate(m.reviewDate)) add('review-date-invalid', 'medium', `Review date "${m.reviewDate}" is not a valid YYYY-MM-DD date.`);
  else {
    const d = daysUntil(m.reviewDate, fromISO)!;
    if (d < 0) add('review-overdue', 'high', `Review date passed ${-d} day(s) ago.`);
    else if (d <= 30) add('review-due-soon', 'low', `Review due in ${d} day(s).`);
  }
  const lc = licenceClass(m.licence);
  if (lc === 'unknown') add('licence-unknown', 'high', 'Licence unknown or unrecognised — commercial use not verified; unknown never passes.');
  if (lc === 'non-commercial') add('licence-non-commercial', 'high', `Non-commercial licence "${m.licence}" — commercial use is not permitted under these terms.`);
  if (lc === 'copyleft') add('licence-copyleft', 'medium', `Copyleft licence "${m.licence}" — commercial use is generally allowed, but share-alike obligations apply; check what must be published.`);
  if (lc === 'proprietary') add('licence-proprietary', 'medium', `Proprietary / provider terms "${m.licence}" — use is governed by the provider's terms, not an open licence; check them.`);
  if (lc === 'restrictive') add('licence-restrictive', 'high', `Restrictive licence "${m.licence}" — check its use restrictions before relying on it.`);
  if (m.deprecationDate) {
    if (!isValidISODate(m.deprecationDate))
      add('deprecation-date-invalid', 'medium', `Deprecation/EOL date "${m.deprecationDate}" is not a valid YYYY-MM-DD date.`);
    else {
      const d = daysUntil(m.deprecationDate, fromISO)!;
      if (d < 0) add('deprecation-passed', 'high', `Deprecation/EOL date passed ${-d} day(s) ago (${m.deprecationDate}) — plan migration off this model.`);
      else if (d <= 90) add('deprecation-soon', 'medium', `Deprecation/EOL in ${d} day(s) (${m.deprecationDate}) — plan migration.`);
    }
  }
  if (m.checkDiff?.length)
    add('upstream-changed', 'medium', `Upstream changed since last check: ${m.checkDiff.join('; ')}. Review the card, then save it to acknowledge.`);
  if (isHighRiskUse(m.purpose) && !m.humanOversight.trim())
    add('high-risk-no-oversight', 'critical', 'High-risk use case with no documented human oversight.');
  if (/^(latest|main|master|stable|)$/i.test(m.version.trim()))
    add('unpinned-version', 'medium', 'Version unpinned ("latest"/blank) — behaviour can change silently.');
  if (m.lastModified && isValidISODate(m.lastModified.slice(0, 10))) {
    const age = daysBetween(m.lastModified.slice(0, 10), fromISO)!;
    if (age > 730) add('stale-upstream', 'low', `Upstream last modified ${age} days ago — check it is still maintained.`);
  }
  const dup = all.some(o => o.id !== m.id && o.approvalStatus !== 'retired' && o.approvalStatus !== 'rejected' &&
    ((!!m.hfId && o.hfId.toLowerCase() === m.hfId.toLowerCase()) ||
     (!!m.provider.trim() && o.name.trim().toLowerCase() === m.name.trim().toLowerCase() &&
      o.provider.trim().toLowerCase() === m.provider.trim().toLowerCase())));
  if (dup) add('duplicate', 'medium', 'Possible duplicate entry for the same model.');
  if (m.deployment === 'unknown') add('deployment-unknown', 'low', 'Deployment type unknown (API / self-hosted / embedded).');
  return flags;
}
export const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3 } as const;
export interface AgendaItem { model: ModelEntry; flags: LintFlag[]; worst: number }
export function reviewAgenda(models: ModelEntry[], fromISO = todayISO()): AgendaItem[] {
  return models.map(model => ({ model, flags: lintModel(model, models, fromISO) }))
    .filter(x => x.flags.length > 0)
    .map(x => ({ ...x, worst: Math.min(...x.flags.map(f => SEV_ORDER[f.severity])) }))
    .sort((a, b) => a.worst - b.worst || b.flags.length - a.flags.length ||
      TIER_ORDER[riskTier(a.model)] - TIER_ORDER[riskTier(b.model)]);
}

export interface HfMeta { hfId: string; licence: string; downloads: number | null;
  downloadsAllTime: number | null; likes: number | null;
  lastModified: string; pipelineTag: string; library: string; gated: boolean; provider: string }
const numOrNull = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
export function parseHfModel(json: any): HfMeta | null {
  if (!json || typeof json !== 'object' || typeof json.id !== 'string' || !json.id) return null;
  const tags: string[] = Array.isArray(json.tags) ? json.tags.filter((t: unknown) => typeof t === 'string') : [];
  const tagLicence = tags.find(t => t.startsWith('license:'))?.slice(8) || '';
  const raw = json.cardData?.license;
  let cardLicence = Array.isArray(raw) ? raw.filter(x => typeof x === 'string').join(', ')
    : typeof raw === 'string' ? raw : '';
  // 'other' hides the real terms (e.g. FLUX.1-dev non-commercial): the
  // named licence in license_name is the honest one to surface.
  if (['', 'other', 'unknown'].includes(cardLicence.toLowerCase()) &&
      typeof json.cardData?.license_name === 'string' && json.cardData.license_name)
    cardLicence = json.cardData.license_name;
  return { hfId: json.id, licence: cardLicence || tagLicence || 'unknown',
    downloads: numOrNull(json.downloads), downloadsAllTime: numOrNull(json.downloadsAllTime),
    likes: numOrNull(json.likes),
    lastModified: typeof json.lastModified === 'string' ? json.lastModified : '',
    pipelineTag: typeof json.pipeline_tag === 'string' ? json.pipeline_tag
      : typeof json.cardData?.pipeline_tag === 'string' ? json.cardData.pipeline_tag : '',
    library: typeof json.library_name === 'string' ? json.library_name : '',
    gated: json.gated === true || json.gated === 'manual' || json.gated === 'auto',
    provider: json.id.includes('/') ? json.id.split('/')[0] : '' };
}
export const hfUrl = (id: string) => `https://huggingface.co/${id}`;
// expand[] is required for downloadsAllTime; listing every field we parse
// keeps the rest of the metadata (expand restricts the response).
const HF_EXPAND = ['downloads','downloadsAllTime','likes','lastModified','pipeline_tag','library_name','gated','cardData','tags']
  .map(f => `expand[]=${encodeURIComponent(f)}`).join('&');
export const hfApiUrl = (id: string) =>
  `https://huggingface.co/api/models/${id.split('/').map(encodeURIComponent).join('/')}?${HF_EXPAND}`;
export const isValidHfId = (id: string) =>
  /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(id.trim()) &&
  !id.includes('..') && !/[.-]$/.test(id.trim());
export function parseIdList(text: string): string[] {
  const out: string[] = []; const seen = new Set<string>();
  for (const raw of text.split(/[\n,;]+/)) {
    let s = raw.trim().replace(/^[-*]\s*/, '').replace(/[)\].]+$/, '');
    const url = s.match(/(?:huggingface\.co|hf\.co)\/(?:models\/)?([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|[A-Za-z0-9._-]+)/);
    if (url) {
      if (/^(datasets|spaces|papers|collections|docs|blog)$/i.test(url[1].split('/')[0])) continue;
      s = url[1];
    }
    s = s.replace(/\/$/, '');
    if (s && isValidHfId(s) && !seen.has(s.toLowerCase())) { seen.add(s.toLowerCase()); out.push(s); }
  }
  return out;
}

/** Accept what users actually paste: bare ID, HF/hf.co URL, trailing slash. */
export function normalizeLookupInput(text: string): string {
  return parseIdList(text)[0] ?? '';
}
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/[\s_-]+/g, ''));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const esc = (v: unknown) => { let s = redactSecrets(String(v ?? ''));
  if (/^[ \t]*[=+\-@]/.test(s) && !/^-\d/.test(s.trim())) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const CSV_COLS = ['id','name','provider','version','hfId','owner','purpose','dataSensitivity','autonomy','humanOversight','approvalStatus','approver','approvalVerified','licence','deployment','reviewDate','deprecationDate','sourceUrl','lastModified','downloads','downloadsAllTime','likes','pipelineTag','gated','providerModelId','pricePromptPer1M','priceCompletionPer1M','priceSource','priceCheckedAt','liveCheckedAt','sample','notes'] as const;
/** Samples are excluded unless explicitly requested (and then labelled). */
export function toCsv(models: ModelEntry[], opts: { includeSamples?: boolean } = {}): string {
  const rows = opts.includeSamples ? models : models.filter(m => !m.sample);
  return [CSV_COLS.join(','), ...rows.map(m => CSV_COLS.map(c =>
    esc(c === 'sourceUrl' ? safeUrl(m.sourceUrl) : (m as any)[c])).join(','))].join('\n');
}
const pick = (r: Record<string, string>, keys: string[]) => { for (const k of keys) if (r[k]) return r[k]; return ''; };
const oneOf = <T extends string>(v: string, allowed: T[], fallback: T): T =>
  (allowed as string[]).includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() as T : fallback;
const parseNum = (v: string): number | null => {
  const n = Number(v.replace(/^'/, '').replace(/,/g, ''));
  return v.trim() && Number.isFinite(n) && n >= 0 ? n : null;
};
const parseBool = (v: string): boolean | undefined =>
  /^(true|yes|1)$/i.test(v.trim()) ? true : /^(false|no|0)$/i.test(v.trim()) ? false : undefined;
export function entryFromRow(r: Record<string, string>, now = new Date().toISOString()): ModelEntry | null {
  const name = pick(r, ['name', 'model', 'modelname']);
  const hfId = pick(r, ['hfid', 'huggingfaceid', 'huggingface']);
  if (!name && !hfId) return null;
  const approvalStatus = oneOf(pick(r, ['approvalstatus', 'status', 'approval']),
    ['proposed','approved','conditional','rejected','retired'], 'proposed');
  const verified = parseBool(pick(r, ['approvalverified']));
  return { id: pick(r, ['id', 'registerid']), name: name || hfId, provider: pick(r, ['provider', 'vendor']),
    version: pick(r, ['version', 'revision']), hfId, owner: pick(r, ['owner', 'modelowner']),
    purpose: pick(r, ['purpose', 'usecase', 'use']),
    dataSensitivity: oneOf(pick(r, ['datasensitivity', 'data']), ['public','internal','confidential','personal','sensitive'], 'internal'),
    autonomy: oneOf(pick(r, ['autonomy']), ['assistive','supervised','autonomous'], 'supervised'),
    humanOversight: pick(r, ['humanoversight', 'oversight']), approvalStatus,
    approver: pick(r, ['approver', 'approvedby']),
    approvalVerified: verified ?? (approvalStatus === 'approved' || approvalStatus === 'conditional' ? false : undefined),
    licence: pick(r, ['licence', 'license']) || 'unknown',
    deployment: oneOf(pick(r, ['deployment']), ['api','self-hosted','embedded','unknown'], 'unknown'),
    reviewDate: pick(r, ['reviewdate', 'review']),
    deprecationDate: pick(r, ['deprecationdate', 'eoldate', 'deprecation', 'eol']),
    sourceUrl: safeUrl(pick(r, ['sourceurl', 'source', 'url'])),
    lastModified: pick(r, ['lastmodified']),
    downloads: parseNum(pick(r, ['downloads'])),
    downloadsAllTime: parseNum(pick(r, ['downloadsalltime'])),
    likes: parseNum(pick(r, ['likes'])),
    pipelineTag: pick(r, ['pipelinetag', 'task']), sample: parseBool(pick(r, ['sample'])) || undefined,
    gated: parseBool(pick(r, ['gated'])),
    providerModelId: pick(r, ['providermodelid', 'openrouterid', 'openrouter']),
    pricePromptPer1M: parseNum(pick(r, ['pricepromptper1m'])),
    priceCompletionPer1M: parseNum(pick(r, ['pricecompletionper1m'])),
    priceSource: pick(r, ['pricesource']), priceCheckedAt: pick(r, ['pricecheckedat']),
    liveCheckedAt: pick(r, ['livecheckedat']), checkDiff: [], liveCheckError: '',
    notes: pick(r, ['notes', 'note']),
    history: [{ at: now, actor: 'import', action: 'Imported (approval not verified)' }],
    createdAt: now, updatedAt: now };
}
export function nextId(models: ModelEntry[]): string {
  const nums = models.filter(m => !m.sample && /^MDL-\d+$/.test(m.id))
    .map(m => parseInt(m.id.slice(4), 10));
  return 'MDL-' + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0');
}
export const blankEntry = (now = new Date().toISOString()): ModelEntry => ({
  id: '', name: '', provider: '', version: '', hfId: '', owner: '', purpose: '',
  dataSensitivity: 'internal', autonomy: 'supervised', humanOversight: '',
  approvalStatus: 'proposed', approver: '', licence: 'unknown', deployment: 'unknown',
  reviewDate: '', deprecationDate: '', sourceUrl: '', lastModified: '', downloads: null, likes: null,
  pipelineTag: '', notes: '', providerModelId: '', pricePromptPer1M: null,
  priceCompletionPer1M: null, priceSource: '', priceCheckedAt: '',
  liveCheckedAt: '', checkDiff: [], liveCheckError: '',
  history: [], createdAt: now, updatedAt: now });

/** Coerce untrusted data (localStorage, JSON import/restore) into a safe entry. */
export function normalizeEntry(raw: any, now = new Date().toISOString()): ModelEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = (v: unknown) => typeof v === 'string' ? v : v == null ? '' : String(v);
  const name = s(raw.name).trim(), hfId = s(raw.hfId).trim();
  if (!name && !hfId) return null;
  const approvalStatus = oneOf(s(raw.approvalStatus), ['proposed','approved','conditional','rejected','retired'], 'proposed');
  return { ...blankEntry(now),
    id: s(raw.id), name: name || hfId, provider: s(raw.provider), version: s(raw.version), hfId,
    owner: s(raw.owner), purpose: s(raw.purpose),
    dataSensitivity: oneOf(s(raw.dataSensitivity), ['public','internal','confidential','personal','sensitive'], 'internal'),
    autonomy: oneOf(s(raw.autonomy), ['assistive','supervised','autonomous'], 'supervised'),
    humanOversight: s(raw.humanOversight), approvalStatus, approver: s(raw.approver),
    approvalVerified: typeof raw.approvalVerified === 'boolean' ? raw.approvalVerified : undefined,
    licence: s(raw.licence) || 'unknown',
    deployment: oneOf(s(raw.deployment), ['api','self-hosted','embedded','unknown'], 'unknown'),
    reviewDate: s(raw.reviewDate), deprecationDate: s(raw.deprecationDate),
    sourceUrl: safeUrl(s(raw.sourceUrl)), lastModified: s(raw.lastModified),
    downloads: numOrNull(raw.downloads), downloadsAllTime: numOrNull(raw.downloadsAllTime),
    likes: numOrNull(raw.likes),
    pipelineTag: s(raw.pipelineTag), notes: s(raw.notes),
    sample: raw.sample === true || undefined,
    gated: typeof raw.gated === 'boolean' ? raw.gated : undefined,
    providerModelId: s(raw.providerModelId),
    pricePromptPer1M: numOrNull(raw.pricePromptPer1M),
    priceCompletionPer1M: numOrNull(raw.priceCompletionPer1M),
    priceSource: s(raw.priceSource), priceCheckedAt: s(raw.priceCheckedAt),
    liveCheckedAt: s(raw.liveCheckedAt),
    checkDiff: Array.isArray(raw.checkDiff) ? raw.checkDiff.filter((x: unknown) => typeof x === 'string') : [],
    liveCheckError: s(raw.liveCheckError),
    history: Array.isArray(raw.history)
      ? raw.history.filter((h: any) => h && typeof h === 'object')
          .map((h: any) => ({ at: s(h.at) || now, actor: s(h.actor) || 'unknown', action: s(h.action), note: h.note ? s(h.note) : undefined }))
      : [],
    createdAt: s(raw.createdAt) || now, updatedAt: s(raw.updatedAt) || now };
}


/** Only http(s) links survive import/export/render — javascript:/data: etc. are dropped. */
export function safeUrl(url: string): string {
  const u = (url || '').trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : '';
}
const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bsk-or-v1-[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bhf_[A-Za-z0-9]{16,}/g, '[redacted]'],
  [/\bgh[pousr]_[A-Za-z0-9]{16,}/g, '[redacted]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [redacted]'],
  [/\b(api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*\S+/gi, '$1=[redacted]'],
];
/** Exports/backups never carry a pasted API key or token out of the register. */
export function redactSecrets(text: string): string {
  let out = text || '';
  for (const [re, sub] of SECRET_PATTERNS) out = out.replace(re, sub);
  return out;
}
const redactDeep = (v: any): any =>
  typeof v === 'string' ? redactSecrets(v)
  : Array.isArray(v) ? v.map(redactDeep)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x)]))
  : v;

/* ---------- OpenRouter live catalogue (no key) ---------- */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export interface OpenRouterModel {
  id: string; name: string; provider: string; contextLength: number | null;
  pricePromptPer1M: number | null; priceCompletionPer1M: number | null;
  expirationDate: string; huggingFaceId: string;
  source: 'OpenRouter'; checkedAt: string;
}
const per1M = (v: unknown): number | null => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : null; // $/token -> $/1M
};
/** Parse GET /api/v1/models. Junk/failure shape -> [] (unknown, never invented). */
export function parseOpenRouterModels(json: any, checkedAt = new Date().toISOString()): OpenRouterModel[] {
  const data = Array.isArray(json?.data) ? json.data : [];
  return data.filter((d: any) => d && typeof d.id === 'string' && d.id.includes('/'))
    .map((d: any) => ({
      id: d.id, name: typeof d.name === 'string' && d.name ? d.name : d.id,
      provider: d.id.split('/')[0],
      contextLength: numOrNull(d.context_length),
      pricePromptPer1M: per1M(d.pricing?.prompt),
      priceCompletionPer1M: per1M(d.pricing?.completion),
      expirationDate: typeof d.expiration_date === 'string' && isValidISODate(d.expiration_date.slice(0, 10))
        ? d.expiration_date.slice(0, 10) : '',
      huggingFaceId: typeof d.hugging_face_id === 'string' ? d.hugging_face_id : '',
      source: 'OpenRouter' as const, checkedAt,
    }));
}
export function searchOpenRouter(models: OpenRouterModel[], query: string, limit = 25): OpenRouterModel[] {
  const q = query.trim().toLowerCase();
  const hits = q ? models.filter(m => `${m.id} ${m.name} ${m.provider}`.toLowerCase().includes(q)) : models;
  return hits.slice(0, limit);
}
export const formatPricePer1M = (v: number | null) =>
  v === null ? 'unknown' : v === 0 ? '$0 (free)' : `$${v < 0.01 ? v.toFixed(4) : v.toFixed(2)}/1M tokens`;
/** Prefill a register card from a live OpenRouter listing. Licence stays
 *  'unknown' — OpenRouter does not publish one, and unknown never passes. */
export function entryFromOpenRouter(m: OpenRouterModel, now = new Date().toISOString()): ModelEntry {
  return { ...blankEntry(now), name: m.name, provider: m.provider, version: m.id,
    hfId: m.huggingFaceId, providerModelId: m.id, licence: 'unknown', deployment: 'api',
    deprecationDate: m.expirationDate, sourceUrl: safeUrl(`https://openrouter.ai/${m.id}`),
    pricePromptPer1M: m.pricePromptPer1M, priceCompletionPer1M: m.priceCompletionPer1M,
    priceSource: 'OpenRouter', priceCheckedAt: m.checkedAt, liveCheckedAt: m.checkedAt,
    pipelineTag: 'text-generation',
    notes: `Pre-filled from live OpenRouter listing (checked ${m.checkedAt.slice(0, 10)}): prompt ${formatPricePer1M(m.pricePromptPer1M)}, completion ${formatPricePer1M(m.priceCompletionPer1M)}${m.contextLength ? `, context ${m.contextLength.toLocaleString('en-US')}` : ''}. OpenRouter does not publish a licence — verify provider terms, then add owner, purpose, approval and a review date.`,
    history: [{ at: now, actor: 'lookup', action: 'Pre-filled from live OpenRouter listing (pricing checked)' }] };
}

/* ---------- live re-check diff ---------- */
export interface LiveSnapshot {
  licence?: string; gated?: boolean; downloads?: number | null;
  downloadsAllTime?: number | null; likes?: number | null; lastModified?: string;
  pricePromptPer1M?: number | null; priceCompletionPer1M?: number | null;
  deprecationDate?: string; source?: string;
}
const show = (v: unknown) => v === null || v === undefined || v === '' ? 'unknown' : String(v);
/** What changed since the stored card. Unknown new values claim nothing. */
export function diffLiveCheck(m: ModelEntry, snap: LiveSnapshot): string[] {
  const diff: string[] = [];
  const cmp = (label: string, oldV: unknown, newV: unknown) => {
    if (newV === null || newV === undefined || newV === '' || newV === 'unknown') return;
    if (String(oldV ?? '') !== String(newV)) diff.push(`${label}: ${show(oldV)} → ${show(newV)}`);
  };
  cmp('licence', m.licence, snap.licence);
  cmp('gated', m.gated === undefined ? '' : m.gated ? 'yes' : 'no',
      snap.gated === undefined ? undefined : snap.gated ? 'yes' : 'no');
  cmp('downloads (30d)', m.downloads, snap.downloads);
  cmp('downloads (all time)', m.downloadsAllTime, snap.downloadsAllTime);
  cmp('likes', m.likes, snap.likes);
  cmp('upstream last modified', m.lastModified?.slice(0, 10), snap.lastModified?.slice(0, 10));
  cmp('prompt price $/1M', m.pricePromptPer1M, snap.pricePromptPer1M);
  cmp('completion price $/1M', m.priceCompletionPer1M, snap.priceCompletionPer1M);
  cmp('deprecation/EOL date', m.deprecationDate, snap.deprecationDate);
  return diff;
}
/** Apply a successful re-check: known values overwrite, unknowns keep the old
 *  value (labelled by the older checked-at), diff is stored for review. */
export function applyLiveCheck(m: ModelEntry, snap: LiveSnapshot, checkedAt = new Date().toISOString()):
  { entry: ModelEntry; diff: string[] } {
  const diff = diffLiveCheck(m, snap);
  const keep = <T,>(newV: T | null | undefined, oldV: T): T =>
    newV === null || newV === undefined || newV === ('' as unknown) || newV === ('unknown' as unknown) ? oldV : newV;
  const entry: ModelEntry = { ...m,
    licence: keep(snap.licence, m.licence), gated: keep(snap.gated, m.gated),
    downloads: keep(snap.downloads, m.downloads),
    downloadsAllTime: keep(snap.downloadsAllTime, m.downloadsAllTime),
    likes: keep(snap.likes, m.likes), lastModified: keep(snap.lastModified, m.lastModified),
    pricePromptPer1M: keep(snap.pricePromptPer1M, m.pricePromptPer1M),
    priceCompletionPer1M: keep(snap.priceCompletionPer1M, m.priceCompletionPer1M),
    priceSource: snap.pricePromptPer1M != null || snap.priceCompletionPer1M != null
      ? (snap.source || m.priceSource) : m.priceSource,
    priceCheckedAt: snap.pricePromptPer1M != null || snap.priceCompletionPer1M != null
      ? checkedAt : m.priceCheckedAt,
    deprecationDate: keep(snap.deprecationDate, m.deprecationDate),
    liveCheckedAt: checkedAt, checkDiff: diff, liveCheckError: '', updatedAt: checkedAt,
    history: [...m.history, { at: checkedAt, actor: 'live-check',
      action: diff.length ? `Live re-check (${snap.source || 'upstream'}): ${diff.join('; ')}`
                          : `Live re-check (${snap.source || 'upstream'}): no changes` }] };
  return { entry, diff };
}
/** A failed re-check changes no facts: old values stay, failure is recorded. */
export function markCheckFailed(m: ModelEntry, message: string, at = new Date().toISOString()): ModelEntry {
  return { ...m, liveCheckError: message, updatedAt: at,
    history: [...m.history, { at, actor: 'live-check', action: `Live re-check failed (values unchanged, may be stale): ${message}` }] };
}

/* ---------- samples, dedupe, totals, backup ---------- */
const dedupeKey = (m: ModelEntry): string =>
  m.hfId ? `hf:${m.hfId.toLowerCase()}`
  : m.providerModelId ? `or:${m.providerModelId.toLowerCase()}`
  : m.provider.trim() ? `np:${m.name.trim().toLowerCase()}|${m.provider.trim().toLowerCase()}`
  : `id:${m.id}`;
/**
 * Merge incoming entries into the register: duplicates (same HF id,
 * OpenRouter id, or name+provider — incl. duplicates inside the incoming
 * batch, so re-importing the same file adds nothing) are skipped and
 * counted; the first real (non-sample) entry auto-clears all SAMPLE cards.
 */
export function mergeEntries(existing: ModelEntry[], incoming: ModelEntry[]):
  { items: ModelEntry[]; added: number; skipped: number; samplesCleared: number } {
  const incomingReal = incoming.some(m => !m.sample);
  const base = incomingReal ? existing.filter(m => !m.sample) : [...existing];
  const samplesCleared = existing.length - base.length;
  const seen = new Set(base.map(dedupeKey));
  const out = [...base]; let added = 0, skipped = 0;
  for (const e of incoming) {
    const key = dedupeKey(e);
    if (seen.has(key)) { skipped++; continue; }
    seen.add(key);
    out.push({ ...e, id: e.id && !out.some(x => x.id === e.id) ? e.id : nextId(out) });
    added++;
  }
  return { items: out, added, skipped, samplesCleared };
}
/** Register totals count real entries only; samples are reported separately. */
export function registerStats(items: ModelEntry[], fromISO = todayISO()) {
  const real = items.filter(m => !m.sample);
  const active = real.filter(m => m.approvalStatus !== 'retired' && m.approvalStatus !== 'rejected');
  return { catalogued: real.length, samples: items.length - real.length,
    needReview: reviewAgenda(real, fromISO).length,
    overdue: active.filter(m => m.reviewDate && (daysUntil(m.reviewDate, fromISO) ?? 0) < 0).length,
    unowned: active.filter(m => !m.owner.trim()).length,
    deprecating: active.filter(m => m.deprecationDate && isValidISODate(m.deprecationDate) &&
      (daysUntil(m.deprecationDate, fromISO) ?? 999) <= 90).length };
}
/** JSON backup: real entries only, secrets redacted, unsafe links dropped. */
export function makeBackup(items: ModelEntry[], exportedAt = new Date().toISOString()): string {
  const entries = items.filter(m => !m.sample)
    .map(m => redactDeep({ ...m, sourceUrl: safeUrl(m.sourceUrl) }));
  return JSON.stringify({ app: 'ModelDocket', backupVersion: 2, exportedAt, entries }, null, 2);
}
/** Restore accepts the v2 envelope and the old bare-array backup; dedupes. */
export function parseBackup(text: string, now = new Date().toISOString()): ModelEntry[] {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data
    : Array.isArray(data?.entries) ? data.entries : null;
  if (!list) throw new Error('not a ModelDocket backup');
  const entries = list.map((d: any) => normalizeEntry(d, now)).filter(Boolean) as ModelEntry[];
  return mergeEntries([], entries).items;
}

/**
 * Labelled SAMPLE scenarios. Model names, HF IDs, licences, tasks and
 * upstream dates are the real public listings (checked 2026-12-26; re-check
 * any time with the live lookup). Owners, purposes, approvals and review
 * dates are invented example governance records — review dates are relative
 * to today so the demo never goes stale. No download counts: those move
 * daily, so samples leave them blank instead of showing stale numbers.
 */
export function samples(fromISO = todayISO()): ModelEntry[] {
  const plus = (d: number) => new Date(Date.parse(fromISO + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
  const base = blankEntry();
  const note = 'SAMPLE scenario — owner, purpose, approval and review date are invented examples. Licence/task/upstream date are the public listing; re-check with live lookup.';
  const hf = (id: string) => `https://huggingface.co/${id}`;
  return [
    { ...base, id: 'MDL-S1', name: 'all-MiniLM-L6-v2 (sentence embeddings)', provider: 'sentence-transformers',
      version: 'all-MiniLM-L6-v2', hfId: 'sentence-transformers/all-MiniLM-L6-v2', owner: 'Search Platform',
      purpose: 'Internal document search ranking', dataSensitivity: 'internal', autonomy: 'assistive',
      humanOversight: 'Search lead reviews ranking changes before release',
      approvalStatus: 'approved', approver: 'AI Governance Board', approvalVerified: true,
      licence: 'apache-2.0', deployment: 'self-hosted', reviewDate: plus(150),
      sourceUrl: hf('sentence-transformers/all-MiniLM-L6-v2'), lastModified: '2026-06-01',
      pipelineTag: 'sentence-similarity', sample: true, notes: note },
    { ...base, id: 'MDL-S2', name: 'Whisper large-v3 (meeting transcription)', provider: 'openai',
      version: 'large-v3', hfId: 'openai/whisper-large-v3', owner: 'IT Services',
      purpose: 'Transcribing internal meeting recordings', dataSensitivity: 'personal', autonomy: 'supervised',
      humanOversight: 'Meeting owner checks transcript before sharing',
      approvalStatus: 'conditional', approver: 'Head of IT', approvalVerified: true,
      licence: 'apache-2.0', deployment: 'self-hosted', reviewDate: plus(21),
      sourceUrl: hf('openai/whisper-large-v3'), lastModified: '2024-08-12',
      pipelineTag: 'automatic-speech-recognition', sample: true, notes: note },
    { ...base, id: 'MDL-S3', name: 'BART-large-CNN (ticket summariser)', provider: 'facebook',
      version: 'latest', hfId: 'facebook/bart-large-cnn', owner: '',
      purpose: 'Summarising customer support tickets', dataSensitivity: 'confidential', autonomy: 'supervised',
      approvalStatus: 'proposed', licence: 'mit', deployment: 'api', reviewDate: plus(-14),
      sourceUrl: hf('facebook/bart-large-cnn'), lastModified: '2024-02-13',
      pipelineTag: 'summarization', sample: true,
      notes: `${note} Example of the forgotten model: nobody owns it, it was never approved, review is overdue.` },
    { ...base, id: 'MDL-S4', name: 'Stable Diffusion XL base 1.0 (marketing images)', provider: 'stabilityai',
      version: '1.0', hfId: 'stabilityai/stable-diffusion-xl-base-1.0', owner: 'Brand Team',
      purpose: 'Draft marketing illustrations', dataSensitivity: 'internal', autonomy: 'assistive',
      humanOversight: 'Designer reviews and edits every published image',
      approvalStatus: 'approved', approver: 'Marketing Director', approvalVerified: true,
      licence: 'openrail++', deployment: 'self-hosted', reviewDate: plus(90),
      sourceUrl: hf('stabilityai/stable-diffusion-xl-base-1.0'), lastModified: '2023-10-30',
      pipelineTag: 'text-to-image', sample: true,
      notes: `${note} Approved, but the OpenRAIL licence still needs its use restrictions checked.` },
    { ...base, id: 'MDL-S5', name: 'Llama 3.1 8B Instruct (internal assistant)', provider: 'meta-llama',
      version: '3.1-8B-Instruct', hfId: 'meta-llama/Llama-3.1-8B-Instruct', owner: 'AI Platform',
      purpose: 'Internal staff Q&A assistant', dataSensitivity: 'confidential', autonomy: 'supervised',
      humanOversight: 'Answers labelled AI-generated; staff verify before acting',
      approvalStatus: 'conditional', approver: 'AI Governance Board', approvalVerified: true,
      licence: 'llama3.1', deployment: 'self-hosted', reviewDate: plus(45),
      sourceUrl: hf('meta-llama/Llama-3.1-8B-Instruct'), lastModified: '2024-09-25',
      pipelineTag: 'text-generation', sample: true,
      notes: `${note} Gated model under the Llama community licence — check its terms, not just the name.` },
    { ...base, id: 'MDL-S6', name: 'BERT base uncased (legacy sentiment classifier)', provider: 'google-bert',
      version: 'bert-base-uncased', hfId: 'google-bert/bert-base-uncased', owner: 'Data Team',
      purpose: 'Classifying product-review sentiment', dataSensitivity: 'internal', autonomy: 'autonomous',
      humanOversight: 'Weekly spot-check of classifications',
      approvalStatus: 'approved', approver: 'Data Lead', approvalVerified: true,
      licence: 'apache-2.0', deployment: 'embedded', reviewDate: plus(-60),
      sourceUrl: hf('google-bert/bert-base-uncased'), lastModified: '2024-02-19',
      pipelineTag: 'fill-mask', sample: true,
      notes: `${note} The legacy model nobody revisited: review overdue and upstream untouched for years.` },
    { ...base, id: 'MDL-S7', name: 'GPT-4o (support copilot, provider API)', provider: 'OpenAI',
      version: 'gpt-4o-2024-08-06', owner: 'Support Operations',
      purpose: 'Drafting customer support replies for agent approval', dataSensitivity: 'personal',
      autonomy: 'supervised', humanOversight: 'Agent edits and sends every reply',
      approvalStatus: 'proposed', licence: 'proprietary', deployment: 'api', reviewDate: plus(12),
      deprecationDate: plus(60),
      pipelineTag: 'text-generation', sample: true,
      notes: 'SAMPLE scenario — API-provider model, so no Hugging Face listing: register it manually and check the provider terms. Owner, purpose and review date are invented examples.' },
    { ...base, id: 'MDL-S8', name: 'CV screening assistant (fictional vendor)', provider: 'ExampleHire',
      version: '1.4', owner: 'People Ops', purpose: 'Hiring — ranking candidate CVs',
      dataSensitivity: 'sensitive', autonomy: 'autonomous', approvalStatus: 'conditional',
      approver: 'CHRO', approvalVerified: true, licence: 'cc-by-nc-4.0', deployment: 'api',
      reviewDate: plus(20), sample: true,
      notes: 'SAMPLE — fictional vendor. High-risk use, restrictive non-commercial licence, no human oversight documented: the card that should stop a meeting.' },
  ];
}
