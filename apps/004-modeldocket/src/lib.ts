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
  licence: string; deployment: Deployment; reviewDate: string; sourceUrl: string;
  lastModified: string; downloads: number | null; likes: number | null;
  pipelineTag: string; notes: string; sample?: boolean;
  history: HistoryEvent[]; createdAt: string; updatedAt: string;
}

export const todayISO = (d = new Date()) => d.toISOString().slice(0, 10);
export function daysBetween(fromISO: string, toISO: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromISO) || !/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return null;
  const a = Date.parse(fromISO + 'T00:00:00Z'), b = Date.parse(toISO + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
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
const HIGH_RISK_USE = /\b(hiring|recruit\w*|credit|loan|lending|insurance|health|medical|diagnos\w*|biometric\w*|facial|emotion|surveillance|benefits|law enforcement)\b/i;
export const isHighRiskUse = (purpose: string) => HIGH_RISK_USE.test(purpose || '');

export type RiskTier = 'low' | 'moderate' | 'high' | 'critical';
export function riskTier(m: Pick<ModelEntry, 'purpose' | 'dataSensitivity' | 'autonomy'>): RiskTier {
  const score = DATA_W[m.dataSensitivity] + AUTO_W[m.autonomy] + (isHighRiskUse(m.purpose) ? 3 : 0);
  if (score >= 7) return 'critical';
  if (score >= 5) return 'high';
  if (score >= 3) return 'moderate';
  return 'low';
}
export const TIER_ORDER: Record<RiskTier, number> = { critical: 0, high: 1, moderate: 2, low: 3 };

const RESTRICTIVE = /(^|[-_ ])(nc|noncommercial|non-commercial|nd|no-derivatives|research-only|gpl|agpl|cc-by-nc|cc-by-nd|openrail)/i;
export function licenceClass(licence: string): 'permissive' | 'restrictive' | 'unknown' {
  const l = (licence || '').trim().toLowerCase();
  if (!l || l === 'unknown' || l === 'other' || l === 'none') return 'unknown';
  if (RESTRICTIVE.test(l) || l.includes('llama') && l.includes('community')) return 'restrictive';
  return 'permissive';
}

export interface LintFlag { rule: string; severity: 'critical' | 'high' | 'medium' | 'low'; message: string }
export function lintModel(m: ModelEntry, all: ModelEntry[], fromISO = todayISO()): LintFlag[] {
  const flags: LintFlag[] = [];
  if (m.approvalStatus === 'retired' || m.approvalStatus === 'rejected') return flags;
  const add = (rule: string, severity: LintFlag['severity'], message: string) => flags.push({ rule, severity, message });
  if (!m.owner.trim()) add('no-owner', 'high', 'No owner — nobody accountable for this model.');
  const approved = m.approvalStatus === 'approved' || m.approvalStatus === 'conditional';
  if (!approved && DATA_W[m.dataSensitivity] >= 2)
    add('unapproved-sensitive-data', 'critical', `${m.approvalStatus} model touching ${m.dataSensitivity} data without approval.`);
  if (approved && !m.approver.trim()) add('no-approver', 'medium', 'Marked approved but no approver recorded.');
  if (!m.reviewDate) add('no-review-date', 'medium', 'No review date set.');
  else {
    const d = daysUntil(m.reviewDate, fromISO);
    if (d !== null && d < 0) add('review-overdue', 'high', `Review date passed ${-d} day(s) ago.`);
    else if (d !== null && d <= 30) add('review-due-soon', 'low', `Review due in ${d} day(s).`);
  }
  const lc = licenceClass(m.licence);
  if (lc === 'unknown') add('licence-unknown', 'high', 'Licence unknown — commercial use not verified.');
  if (lc === 'restrictive') add('licence-restrictive', 'high', `Restrictive licence "${m.licence}" — check commercial-use terms.`);
  if (isHighRiskUse(m.purpose) && !m.humanOversight.trim())
    add('high-risk-no-oversight', 'critical', 'High-risk use case with no documented human oversight.');
  if (/^(latest|main|master|stable|)$/i.test(m.version.trim()))
    add('unpinned-version', 'medium', 'Version unpinned ("latest"/blank) — behaviour can change silently.');
  if (m.lastModified) {
    const age = daysBetween(m.lastModified.slice(0, 10), fromISO);
    if (age !== null && age > 730) add('stale-upstream', 'low', `Upstream last modified ${age} days ago.`);
  }
  const dup = all.some(o => o.id !== m.id && o.approvalStatus !== 'retired' &&
    ((m.hfId && o.hfId.toLowerCase() === m.hfId.toLowerCase()) ||
     (o.name.trim().toLowerCase() === m.name.trim().toLowerCase() && o.provider.trim().toLowerCase() === m.provider.trim().toLowerCase())));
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

export interface HfMeta { hfId: string; licence: string; downloads: number | null; likes: number | null;
  lastModified: string; pipelineTag: string; library: string; gated: boolean; provider: string }
export function parseHfModel(json: any): HfMeta | null {
  if (!json || typeof json !== 'object' || typeof json.id !== 'string') return null;
  const tags: string[] = Array.isArray(json.tags) ? json.tags : [];
  const tagLicence = tags.find(t => typeof t === 'string' && t.startsWith('license:'))?.slice(8) || '';
  const cardLicence = typeof json.cardData?.license === 'string' ? json.cardData.license : '';
  return { hfId: json.id, licence: cardLicence || tagLicence || 'unknown',
    downloads: typeof json.downloads === 'number' ? json.downloads : null,
    likes: typeof json.likes === 'number' ? json.likes : null,
    lastModified: typeof json.lastModified === 'string' ? json.lastModified : '',
    pipelineTag: typeof json.pipeline_tag === 'string' ? json.pipeline_tag : '',
    library: typeof json.library_name === 'string' ? json.library_name : '',
    gated: json.gated === true || json.gated === 'manual' || json.gated === 'auto',
    provider: json.id.includes('/') ? json.id.split('/')[0] : '' };
}
export const hfUrl = (id: string) => `https://huggingface.co/${id}`;
export const hfApiUrl = (id: string) => `https://huggingface.co/api/models/${id.split('/').map(encodeURIComponent).join('/')}`;
export const isValidHfId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/.test(id.trim());
export function parseIdList(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\n,;]+/)) {
    let s = raw.trim().replace(/^[-*]\s*/, '');
    const url = s.match(/huggingface\.co\/(?:models\/)?([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|[A-Za-z0-9._-]+)/);
    if (url) s = url[1];
    s = s.replace(/\/$/, '');
    if (s && isValidHfId(s) && !out.includes(s)) out.push(s);
  }
  return out;
}

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) rows.push(row);
  if (rows.length < 2) return [];
  const head = rows[0].map(h => h.trim().toLowerCase().replace(/[\s_-]+/g, ''));
  return rows.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
const esc = (v: unknown) => { let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export const CSV_COLS = ['id','name','provider','version','hfId','owner','purpose','dataSensitivity','autonomy','humanOversight','approvalStatus','approver','licence','deployment','reviewDate','sourceUrl','lastModified','downloads','likes','pipelineTag','notes'] as const;
export function toCsv(models: ModelEntry[]): string {
  return [CSV_COLS.join(','), ...models.map(m => CSV_COLS.map(c => esc((m as any)[c])).join(','))].join('\n');
}
const pick = (r: Record<string, string>, keys: string[]) => { for (const k of keys) if (r[k]) return r[k]; return ''; };
const oneOf = <T extends string>(v: string, allowed: T[], fallback: T): T =>
  (allowed as string[]).includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() as T : fallback;
export function entryFromRow(r: Record<string, string>, now = new Date().toISOString()): ModelEntry | null {
  const name = pick(r, ['name', 'model', 'modelname']);
  const hfId = pick(r, ['hfid', 'huggingfaceid', 'huggingface']);
  if (!name && !hfId) return null;
  return { id: pick(r, ['id', 'registerid']), name: name || hfId, provider: pick(r, ['provider', 'vendor']),
    version: pick(r, ['version', 'revision']), hfId, owner: pick(r, ['owner', 'modelowner']),
    purpose: pick(r, ['purpose', 'usecase', 'use']),
    dataSensitivity: oneOf(pick(r, ['datasensitivity', 'data']), ['public','internal','confidential','personal','sensitive'], 'internal'),
    autonomy: oneOf(pick(r, ['autonomy']), ['assistive','supervised','autonomous'], 'supervised'),
    humanOversight: pick(r, ['humanoversight', 'oversight']),
    approvalStatus: oneOf(pick(r, ['approvalstatus', 'status', 'approval']), ['proposed','approved','conditional','rejected','retired'], 'proposed'),
    approver: pick(r, ['approver', 'approvedby']), licence: pick(r, ['licence', 'license']) || 'unknown',
    deployment: oneOf(pick(r, ['deployment']), ['api','self-hosted','embedded','unknown'], 'unknown'),
    reviewDate: pick(r, ['reviewdate', 'review']), sourceUrl: pick(r, ['sourceurl', 'source', 'url']),
    lastModified: pick(r, ['lastmodified']), downloads: null, likes: null,
    pipelineTag: pick(r, ['pipelinetag', 'task']), notes: pick(r, ['notes', 'note']),
    history: [{ at: now, actor: 'import', action: 'Imported (approval not verified)' }],
    createdAt: now, updatedAt: now };
}
export function nextId(models: ModelEntry[]): string {
  const nums = models.map(m => parseInt(m.id.replace(/\D/g, ''), 10)).filter(n => !Number.isNaN(n));
  return 'MDL-' + String((nums.length ? Math.max(...nums) : 0) + 1).padStart(3, '0');
}
export const blankEntry = (now = new Date().toISOString()): ModelEntry => ({
  id: '', name: '', provider: '', version: '', hfId: '', owner: '', purpose: '',
  dataSensitivity: 'internal', autonomy: 'supervised', humanOversight: '',
  approvalStatus: 'proposed', approver: '', licence: 'unknown', deployment: 'unknown',
  reviewDate: '', sourceUrl: '', lastModified: '', downloads: null, likes: null,
  pipelineTag: '', notes: '', history: [], createdAt: now, updatedAt: now });
export function samples(fromISO = todayISO()): ModelEntry[] {
  const plus = (d: number) => new Date(Date.parse(fromISO + 'T00:00:00Z') + d * 86400000).toISOString().slice(0, 10);
  const base = blankEntry();
  return [
    { ...base, id: 'MDL-S1', name: 'Sample: Support chatbot (free tier)', provider: 'ExampleAI', version: 'latest',
      purpose: 'Customer support chat replies', dataSensitivity: 'personal', autonomy: 'supervised',
      approvalStatus: 'proposed', licence: 'unknown', deployment: 'api', reviewDate: plus(-14), sample: true,
      notes: 'SAMPLE — a team started using this without recording approval.' },
    { ...base, id: 'MDL-S2', name: 'Sample: Sentence embeddings', provider: 'sentence-transformers', version: 'v2.2.2',
      hfId: 'sentence-transformers/all-MiniLM-L6-v2', owner: 'Search Team', purpose: 'Internal document search ranking',
      dataSensitivity: 'internal', autonomy: 'assistive', humanOversight: 'Search lead reviews ranking changes',
      approvalStatus: 'approved', approver: 'AI Governance Board', licence: 'apache-2.0', deployment: 'self-hosted',
      reviewDate: plus(150), sourceUrl: 'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2', sample: true },
    { ...base, id: 'MDL-S3', name: 'Sample: CV screening assistant', provider: 'HireTools', version: '1.4',
      owner: 'People Ops', purpose: 'Hiring — ranking candidate CVs', dataSensitivity: 'sensitive', autonomy: 'autonomous',
      approvalStatus: 'conditional', approver: 'CHRO', licence: 'cc-by-nc-4.0', deployment: 'api',
      reviewDate: plus(20), sample: true, notes: 'SAMPLE — high-risk use, restrictive licence, no oversight documented.' },
  ];
}
