// SupplierPapers core: supplier document expiry & required-set compliance.
// Advance standards: sample labelled, auto-purged on first real data, excluded
// from metrics/exports; unknown expiry/status never compliant; superseded /
// revoked documents never satisfy a requirement (and never alert on their own);
// missing required document types are findings; secrets redacted/refused;
// dedupe; provenance source + checked-at.

export type DocType = 'insurance' | 'iso' | 'tax' | 'nda' | 'audit' | 'other' | 'unknown';
export type DocStatus = 'active' | 'superseded' | 'expired' | 'revoked' | 'unknown';
export type ExpiryState = 'dated' | 'none' | 'unknown';
export type Category = 'complete' | 'expiring' | 'expired' | 'missing' | 'unknown';
export type ReqState = 'ok' | 'expiring' | 'expired' | 'missing' | 'unknown';
export type Severity = 'critical' | 'high' | 'medium' | 'info';

export interface Supplier {
  id: string; name: string; category: string; contact: string;
  requiredTypes: DocType[] | null; // null = use category template
  source: string; checkedAt: string; sample?: boolean;
}
export interface SupplierDoc {
  id: string; supplierId: string; supplierName: string; type: DocType;
  title: string; issuer: string; reference: string;
  issuedAt: string | null; expiryAt: string | null; expiryState: ExpiryState;
  status: DocStatus; source: string; checkedAt: string; sample?: boolean;
}
export interface State { suppliers: Supplier[]; documents: SupplierDoc[] }
export interface Finding { code: string; severity: Severity; label: string; type?: DocType }
export interface ReqResult { type: DocType; state: ReqState; doc: SupplierDoc | null; daysToExpiry: number | null }
export interface Compliance {
  supplier: Supplier; category: Category; required: DocType[];
  results: ReqResult[]; findings: Finding[];
}

export const DOC_TYPES: DocType[] = ['insurance', 'iso', 'tax', 'nda', 'audit', 'other'];
export const TYPE_LABEL: Record<DocType, string> = {
  insurance: 'Insurance certificate', iso: 'ISO / quality certificate', tax: 'Tax document',
  nda: 'NDA', audit: 'Audit report', other: 'Other document', unknown: 'Unknown type',
};
/** Required-set templates by supplier category (matched loosely). */
export const TEMPLATES: Record<string, DocType[]> = {
  manufacturing: ['insurance', 'iso', 'tax', 'audit'],
  software: ['insurance', 'nda', 'tax'],
  logistics: ['insurance', 'tax', 'audit'],
  healthcare: ['insurance', 'iso', 'nda', 'audit'],
  construction: ['insurance', 'iso', 'tax'],
  services: ['insurance', 'nda', 'tax'],
  default: ['insurance', 'tax', 'nda'],
};
export function templateFor(category: string): DocType[] {
  const c = category.toLowerCase();
  for (const k of Object.keys(TEMPLATES)) if (k !== 'default' && c.includes(k)) return [...TEMPLATES[k]];
  if (/(factory|industrial|hardware|component)/.test(c)) return [...TEMPLATES.manufacturing];
  if (/(saas|it |tech|digital|cloud)/.test(c)) return [...TEMPLATES.software];
  if (/(freight|transport|shipping|warehouse)/.test(c)) return [...TEMPLATES.logistics];
  if (/(medical|pharma|clinic)/.test(c)) return [...TEMPLATES.healthcare];
  return [...TEMPLATES.default];
}
export const requiredFor = (s: Supplier): DocType[] =>
  s.requiredTypes?.length ? [...s.requiredTypes] : templateFor(s.category);

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const DAY = 86400000;
export const nowIso = () => new Date().toISOString();
export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const supplierKey = (name: string) => name.trim().toLowerCase();

/** Strict date parse: ISO, epoch s/ms, offset-aware; impossible dates rejected. */
export function parseDate(v: unknown): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v > 1e12 ? v : v > 1e9 ? v * 1000 : NaN;
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms); return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const s = String(v).trim(); if (!s) return null;
  if (/^\d{10}(\.\d+)?$/.test(s) || /^\d{13}$/.test(s)) return parseDate(Number(s));
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (m) {
    const [, y, mo, da, h = '0', mi = '0', se = '0'] = m;
    const probe = new Date(Date.UTC(+y, +mo - 1, +da));
    if (probe.getUTCFullYear() !== +y || probe.getUTCMonth() !== +mo - 1 || probe.getUTCDate() !== +da) return null;
    if (+h > 23 || +mi > 59 || +se > 59) return null;
    const d = new Date(s.replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) || !/\d{4}/.test(s) ? null : d.toISOString();
}
export function calendarDaysTo(iso: string, now: Date): number {
  const d = new Date(iso);
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((a - b) / DAY);
}

// ---- secrets -------------------------------------------------------------
const SECRET_FIELD = /(api[_-]?key|sdk[_-]?key|access[_-]?token|auth|secret|password|passwd|credential|private[_-]?key|bearer|session)/i;
const SECRET_VALUE = /(sk-[A-Za-z0-9_-]{8,}|api[_-]?key\s*[:=]|access[_-]?token\s*[:=]|bearer\s+[A-Za-z0-9._-]{8,}|-----BEGIN|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})/i;
export const isSecretField = (k: string) => SECRET_FIELD.test(k);
export const looksSecret = (v: string) => SECRET_VALUE.test(v);
export function redactSecrets(s: string): { text: string; redacted: boolean } {
  if (!looksSecret(s)) return { text: s, redacted: false };
  return { text: s.replace(/\S*(sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]+|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16})\S*/gi, '[redacted]')
    .replace(/(api[_-]?key|access[_-]?token|bearer)\s*[:=]?\s*\S+/gi, '$1 [redacted]'), redacted: true };
}

// ---- compliance ------------------------------------------------------------
export function parseDocType(v: unknown): DocType {
  const s = String(v ?? '').toLowerCase().trim();
  if (!s) return 'unknown';
  if (/(insurance|liability|indemnity|policy)/.test(s)) return 'insurance';
  if (/(iso|9001|27001|14001|45001|quality|certification|certificate)/.test(s)) return 'iso';
  if (/(tax|vat|gst|w-?9|w-?8|pan\b|tin\b)/.test(s)) return 'tax';
  if (/(nda|non[-_ ]?disclosure|confidentiality)/.test(s)) return 'nda';
  if (/(audit|soc ?2|pen ?test|assessment)/.test(s)) return 'audit';
  if (s === 'other') return 'other';
  return 'unknown';
}
export function parseDocStatus(v: unknown): DocStatus {
  const s = String(v ?? '').toLowerCase().trim();
  if (['active', 'valid', 'current', 'approved', 'verified', 'in_force', 'in force'].includes(s)) return 'active';
  if (['superseded', 'replaced', 'archived', 'old'].includes(s)) return 'superseded';
  if (['expired', 'lapsed'].includes(s)) return 'expired';
  if (['revoked', 'withdrawn', 'cancelled', 'canceled', 'invalid'].includes(s)) return 'revoked';
  return 'unknown';
}

/** Judge one required type from its documents. Superseded/revoked never count. */
export function assessRequirement(type: DocType, docs: SupplierDoc[], now = new Date()): ReqResult {
  const mine = docs.filter(d => d.type === type);
  const current = mine.filter(d => d.status === 'active' || d.status === 'unknown');
  if (!current.length) return { type, state: 'missing', doc: null, daysToExpiry: null };
  // Best evidence wins: latest dated expiry among active docs.
  const dated = current.filter(d => d.expiryState === 'dated' && d.expiryAt)
    .sort((a, b) => (b.expiryAt! > a.expiryAt! ? 1 : -1));
  const best = dated.find(d => d.status === 'active') ?? dated[0];
  if (best) {
    const days = calendarDaysTo(best.expiryAt!, now);
    if (best.status === 'unknown')
      return { type, state: 'unknown', doc: best, daysToExpiry: days };
    if (days < 0) return { type, state: 'expired', doc: best, daysToExpiry: days };
    if (days <= 30) return { type, state: 'expiring', doc: best, daysToExpiry: days };
    return { type, state: 'ok', doc: best, daysToExpiry: days };
  }
  // No dated current doc: no-expiry / unknown expiry / unknown status — never compliant.
  const doc = current[0];
  return { type, state: 'unknown', doc, daysToExpiry: null };
}

export function compliance(s: Supplier, documents: SupplierDoc[], now = new Date()): Compliance {
  const docs = documents.filter(d => d.supplierId === s.id
    || supplierKey(d.supplierName) === supplierKey(s.name));
  const required = requiredFor(s);
  const results = required.map(t => assessRequirement(t, docs, now));
  const findings: Finding[] = [];
  for (const r of results) {
    const label = TYPE_LABEL[r.type];
    if (r.state === 'missing')
      findings.push({ code: 'missing', severity: 'high', type: r.type,
        label: `Missing required ${label} — no current document on file (superseded/revoked copies do not count)` });
    else if (r.state === 'expired')
      findings.push({ code: 'expired', severity: 'critical', type: r.type,
        label: `${label} EXPIRED ${-(r.daysToExpiry ?? 0)}d ago (${r.doc!.expiryAt!.slice(0, 10)}) — renew before ordering` });
    else if (r.state === 'expiring')
      findings.push({ code: 'expiring', severity: 'medium', type: r.type,
        label: `${label} expires in ${r.daysToExpiry}d (≤30d) — start renewal` });
    else if (r.state === 'unknown')
      findings.push({ code: 'unknown', severity: 'high', type: r.type,
        label: r.doc?.status === 'unknown'
          ? `${label} status unknown — never assume compliant, verify it`
          : r.doc?.expiryState === 'none'
            ? `${label} has no expiry recorded — verify whether it truly never expires`
            : `${label} expiry unknown — never compliant until verified` });
  }
  if (!s.contact.trim())
    findings.push({ code: 'no-contact', severity: 'info', label: 'No supplier contact — nobody to chase' });
  const category: Category = results.some(r => r.state === 'expired') ? 'expired'
    : results.some(r => r.state === 'missing') ? 'missing'
    : results.some(r => r.state === 'unknown') ? 'unknown'
    : results.some(r => r.state === 'expiring') ? 'expiring' : 'complete';
  return { supplier: s, category, required, results, findings };
}

export const realSuppliers = (s: State) => s.suppliers.filter(x => !x.sample);
export const realDocs = (s: State) => s.documents.filter(x => !x.sample);
export function metrics(s: State, now = new Date()) {
  const real = realSuppliers(s);
  if (!real.length) return null;
  const counts: Record<Category, number> = { complete: 0, expiring: 0, expired: 0, missing: 0, unknown: 0 };
  for (const sup of real) counts[compliance(sup, realDocs(s), now).category]++;
  return { total: real.length, counts, documents: realDocs(s).length };
}
/** Chase list grouped by supplier, worst first; complete suppliers excluded. */
export function chaseList(s: State, now = new Date()): Compliance[] {
  const order: Category[] = ['expired', 'missing', 'unknown', 'expiring', 'complete'];
  return realSuppliers(s).map(sup => compliance(sup, realDocs(s), now))
    .filter(c => c.category !== 'complete')
    .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category)
      || a.supplier.name.localeCompare(b.supplier.name));
}

// ---- import ------------------------------------------------------------------
const ALIASES: Record<string, string[]> = {
  supplier: ['supplier', 'supplier_name', 'vendor', 'vendor_name', 'company', 'name', 'partner'],
  category: ['category', 'supplier_category', 'type_of_supplier', 'industry', 'segment'],
  contact: ['contact', 'contact_email', 'email', 'owner', 'account_manager'],
  type: ['document_type', 'doc_type', 'type', 'document', 'kind'],
  title: ['title', 'document_title', 'file_name', 'filename'],
  issuer: ['issuer', 'issued_by', 'insurer', 'certifier', 'authority', 'provider'],
  reference: ['reference', 'ref', 'policy_number', 'certificate_number', 'document_number', 'number', 'id'],
  issuedAt: ['issued_at', 'issued', 'issue_date', 'valid_from', 'effective', 'effective_date', 'start_date'],
  expiryAt: ['expiry_at', 'expiry', 'expiry_date', 'expires', 'expires_at', 'valid_to', 'valid_until', 'end_date', 'renewal_date'],
  status: ['status', 'document_status', 'state'],
  requiredTypes: ['required_types', 'required', 'required_documents'],
};
const normKey = (k: string) => k.toLowerCase().replace(/[\s-]+/g, '_');
function pick(row: Record<string, unknown>, field: string): unknown {
  const byNorm = new Map(Object.entries(row).map(([k, v]) => [normKey(k), v]));
  for (const a of ALIASES[field]) {
    const v = byNorm.get(normKey(a));
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
function hasField(row: Record<string, unknown>, field: string): boolean {
  const byNorm = new Map(Object.entries(row).map(([k, v]) => [normKey(k), v]));
  return ALIASES[field].some(a => byNorm.has(normKey(a)));
}
const NO_EXPIRY = ['none', 'never', 'no expiry', 'no-expiry', 'permanent', 'indefinite', 'n/a', 'na', '-'];
function parseExpiry(row: Record<string, unknown>): { expiryAt: string | null; expiryState: ExpiryState } {
  if (!hasField(row, 'expiryAt')) return { expiryAt: null, expiryState: 'unknown' };
  const raw = pick(row, 'expiryAt');
  if (raw === undefined) return { expiryAt: null, expiryState: 'none' };
  if (typeof raw === 'string' && NO_EXPIRY.includes(raw.toLowerCase().trim()))
    return { expiryAt: null, expiryState: 'none' };
  const parsed = parseDate(raw);
  return parsed ? { expiryAt: parsed, expiryState: 'dated' } : { expiryAt: null, expiryState: 'unknown' };
}
function parseRequired(v: unknown): DocType[] | null {
  if (v == null || v === '') return null;
  const parts = Array.isArray(v) ? v : String(v).split(/[;,|]/);
  const types = parts.map(p => parseDocType(p)).filter(t => t !== 'unknown');
  return types.length ? [...new Set(types)] : null;
}
export const docIdentity = (d: Pick<SupplierDoc, 'supplierName' | 'type' | 'issuer' | 'expiryAt' | 'reference'>) =>
  `${supplierKey(d.supplierName)}|${d.type}|${d.issuer.toLowerCase()}|${d.expiryAt?.slice(0, 10) ?? ''}|${d.reference.toLowerCase()}`;

export interface ImportResult {
  suppliers: Supplier[]; documents: SupplierDoc[];
  skipped: number; reasons: string[]; redacted: number; duplicates: number;
}
export function rowsToData(rows: unknown[], source: string): ImportResult {
  const suppliers = new Map<string, Supplier>();
  const documents: SupplierDoc[] = [];
  const reasons: string[] = []; let skipped = 0, redacted = 0, duplicates = 0;
  const seen = new Map<string, number>();
  rows.forEach((raw, i) => {
    if (!raw || typeof raw !== 'object') { skipped++; reasons.push(`Row ${i + 1}: not an object`); return; }
    const row = { ...(raw as Record<string, unknown>) };
    for (const k of Object.keys(row)) if (isSecretField(k)) { delete row[k]; redacted++; }
    const clean = (v: unknown) => { const r = redactSecrets(String(v ?? '')); if (r.redacted) redacted++; return r.text; };
    const rawName = String(pick(row, 'supplier') ?? '').trim();
    if (!rawName) { skipped++; reasons.push(`Row ${i + 1}: missing supplier/vendor`); return; }
    if (looksSecret(rawName)) { skipped++; redacted++; reasons.push(`Row ${i + 1}: supplier looked like a secret — refused`); return; }
    const name = clean(rawName);
    const key = supplierKey(name);
    if (!suppliers.has(key)) {
      suppliers.set(key, { id: uid(), name, category: clean(pick(row, 'category') ?? ''),
        contact: clean(pick(row, 'contact') ?? ''), requiredTypes: parseRequired(pick(row, 'requiredTypes')),
        source, checkedAt: nowIso() });
    } else {
      const sup = suppliers.get(key)!;
      if (!sup.category) sup.category = clean(pick(row, 'category') ?? '');
      if (!sup.contact) sup.contact = clean(pick(row, 'contact') ?? '');
      if (!sup.requiredTypes) sup.requiredTypes = parseRequired(pick(row, 'requiredTypes'));
    }
    const type = parseDocType(pick(row, 'type') ?? pick(row, 'title'));
    const hasDoc = hasField(row, 'type') || hasField(row, 'title') || hasField(row, 'expiryAt')
      || hasField(row, 'issuer') || hasField(row, 'reference');
    if (!hasDoc) return; // supplier-only row is valid
    const { expiryAt, expiryState } = parseExpiry(row);
    const doc: SupplierDoc = {
      id: uid(), supplierId: suppliers.get(key)!.id, supplierName: name, type,
      title: clean(pick(row, 'title') ?? ''), issuer: clean(pick(row, 'issuer') ?? ''),
      reference: clean(pick(row, 'reference') ?? ''),
      issuedAt: parseDate(pick(row, 'issuedAt')), expiryAt, expiryState,
      status: hasField(row, 'status') ? parseDocStatus(pick(row, 'status')) : 'unknown',
      source, checkedAt: nowIso(),
    };
    const identity = docIdentity(doc);
    const dupAt = seen.get(identity);
    if (dupAt !== undefined) {
      duplicates++;
      documents[dupAt] = { ...doc, id: documents[dupAt].id };
      return;
    }
    seen.set(identity, documents.length); documents.push(doc);
  });
  return { suppliers: [...suppliers.values()], documents, skipped, reasons, redacted, duplicates };
}

export function parseCsv(text: string): Record<string, string>[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];
  const delim = ['\t', ';', ','].sort((a, b) => lines[0].split(b).length - lines[0].split(a).length)[0];
  const split = (line: string) => {
    const cells: string[] = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === delim) { cells.push(cur.trim()); cur = ''; }
      else cur += c;
    }
    cells.push(cur.trim()); return cells;
  };
  const head = split(lines[0]);
  return lines.slice(1).map(l => Object.fromEntries(head.map((h, i) => [h, split(l)[i] ?? ''])));
}

export function parseImport(text: string, source = 'import'): ImportResult {
  const empty = (reasons: string[]): ImportResult =>
    ({ suppliers: [], documents: [], skipped: reasons.length, reasons, redacted: 0, duplicates: 0 });
  const t = text.trim();
  if (!t) return empty(['Empty import']);
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const data = JSON.parse(t);
      const rows = Array.isArray(data) ? data
        : data.documents ?? data.suppliers ?? data.items ?? data.data ?? data.results ?? [data];
      return rowsToData(Array.isArray(rows) ? rows : [rows], source);
    } catch { return empty(['Invalid JSON']); }
  }
  if (t.split('\n').every(l => !l.trim() || l.trim().startsWith('{'))) {
    const rows: unknown[] = []; let bad = 0;
    for (const l of t.split('\n')) { if (!l.trim()) continue; try { rows.push(JSON.parse(l)); } catch { bad++; } }
    const r = rowsToData(rows, source); r.skipped += bad; return r;
  }
  return rowsToData(parseCsv(t), source);
}

// ---- merge / add ---------------------------------------------------------------
export interface Diff { added: string[]; removed: string[]; changed: string[]; unchanged: number }
const docLabel = (d: SupplierDoc) => `${d.supplierName} — ${TYPE_LABEL[d.type]}`;
const comparable = (d: SupplierDoc) => JSON.stringify([d.title, d.issuer, d.reference,
  d.issuedAt, d.expiryAt, d.expiryState, d.status]);
export function diffDocs(current: SupplierDoc[], incoming: SupplierDoc[]): Diff {
  const cur = new Map(current.filter(d => !d.sample).map(d => [docIdentity(d), d]));
  const inc = new Map(incoming.map(d => [docIdentity(d), d]));
  const added: string[] = [], changed: string[] = []; let unchanged = 0;
  for (const [k, d] of inc) {
    const prev = cur.get(k);
    if (!prev) added.push(docLabel(d));
    else if (comparable(prev) !== comparable(d)) changed.push(docLabel(d));
    else unchanged++;
  }
  const removed = [...cur.values()].filter(d => !inc.has(docIdentity(d))).map(docLabel);
  return { added, removed, changed, unchanged };
}
export function mergeImport(state: State, incoming: ImportResult, fullSnapshot = false):
  { state: State; diff: Diff } {
  const diff = diffDocs(state.documents, incoming.documents);
  const suppliers = new Map(realSuppliers(state).map(s => [supplierKey(s.name), s]));
  for (const s of incoming.suppliers) {
    const prev = suppliers.get(supplierKey(s.name));
    suppliers.set(supplierKey(s.name), prev
      ? { ...prev, category: s.category || prev.category, contact: s.contact || prev.contact,
          requiredTypes: s.requiredTypes ?? prev.requiredTypes, checkedAt: s.checkedAt }
      : s);
  }
  const idByKey = new Map([...suppliers.values()].map(s => [supplierKey(s.name), s.id]));
  const byIdentity = new Map(realDocs(state).map(d => [docIdentity(d), d]));
  const documents: SupplierDoc[] = [];
  for (const d of incoming.documents) {
    const prev = byIdentity.get(docIdentity(d));
    documents.push({ ...d, id: prev?.id ?? d.id,
      supplierId: idByKey.get(supplierKey(d.supplierName)) ?? d.supplierId });
    byIdentity.delete(docIdentity(d));
  }
  if (!fullSnapshot) documents.push(...byIdentity.values());
  // Suppliers referenced by kept documents stay even on full snapshot of docs.
  return { state: { suppliers: [...suppliers.values()], documents }, diff };
}
const sampleOnly = (s: State) =>
  (s.suppliers.length > 0 && realSuppliers(s).length === 0)
  || (s.documents.length > 0 && realDocs(s).length === 0);
export function addSupplier(state: State, sup: Supplier): State {
  return sampleOnly(state) ? { suppliers: [sup], documents: [] }
    : { suppliers: [...realSuppliers(state), sup], documents: realDocs(state) };
}
export function addDocument(state: State, doc: SupplierDoc): State {
  if (sampleOnly(state)) {
    const sup: Supplier = { id: doc.supplierId, name: doc.supplierName, category: '',
      contact: '', requiredTypes: null, source: 'manual', checkedAt: nowIso() };
    return { suppliers: [sup], documents: [doc] };
  }
  const exists = realSuppliers(state).some(s => s.id === doc.supplierId
    || supplierKey(s.name) === supplierKey(doc.supplierName));
  const suppliers = exists ? realSuppliers(state)
    : [...realSuppliers(state), { id: doc.supplierId, name: doc.supplierName, category: '',
        contact: '', requiredTypes: null, source: 'manual', checkedAt: nowIso() }];
  return { suppliers, documents: [...realDocs(state), doc] };
}

// ---- export / backup ---------------------------------------------------------
export const escMd = (s: string) => s.replace(/([\\`*_{}[\]()#+\-.!|<>~=])/g, '\\$1').replace(/\n/g, ' ');
export const csvCell = (s: string) => {
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
};
export function evidenceMarkdown(s: State, now = new Date()): string {
  const real = realSuppliers(s);
  const lines = ['# SupplierPapers evidence pack', '',
    `Generated ${now.toISOString()} · ${real.length} real suppliers (sample excluded)`, ''];
  for (const cat of ['expired', 'missing', 'unknown', 'expiring', 'complete'] as Category[]) {
    const group = real.map(sup => compliance(sup, realDocs(s), now)).filter(c => c.category === cat);
    lines.push(`## ${cat} (${group.length})`, '');
    for (const c of group) {
      lines.push(`### ${escMd(c.supplier.name)} — ${escMd(c.supplier.category || 'category unknown')} · contact ${escMd(c.supplier.contact || '(none)')}`);
      lines.push(`Required: ${c.required.map(t => TYPE_LABEL[t]).join(', ')}`);
      for (const r of c.results)
        lines.push(`- ${TYPE_LABEL[r.type]}: **${r.state}**${r.doc
          ? ` — ${escMd(r.doc.issuer || 'issuer unknown')}, ref ${escMd(r.doc.reference || '—')}, expiry ${r.doc.expiryState === 'dated' ? r.doc.expiryAt!.slice(0, 10) : r.doc.expiryState}, status ${r.doc.status}, source ${escMd(r.doc.source)}, checked ${r.doc.checkedAt.slice(0, 10)}`
          : ' — no current document'}`);
      for (const f of c.findings) lines.push(`  - [${f.severity}] ${escMd(f.label)}`);
      lines.push('');
    }
  }
  return lines.join('\n');
}
export function evidenceCsv(s: State, now = new Date()): string {
  const head = ['supplier', 'category', 'contact', 'compliance', 'required_type', 'state',
    'issuer', 'reference', 'issued', 'expiry', 'expiry_state', 'status', 'days_to_expiry', 'source', 'checked_at'];
  const rows: string[] = [];
  for (const sup of realSuppliers(s)) {
    const c = compliance(sup, realDocs(s), now);
    for (const r of c.results)
      rows.push([sup.name, sup.category, sup.contact, c.category, r.type, r.state,
        r.doc?.issuer ?? '', r.doc?.reference ?? '', r.doc?.issuedAt?.slice(0, 10) ?? '',
        r.doc?.expiryAt?.slice(0, 10) ?? '', r.doc?.expiryState ?? '', r.doc?.status ?? '',
        r.daysToExpiry == null ? '' : String(r.daysToExpiry),
        r.doc?.source ?? '', r.doc?.checkedAt ?? ''].map(csvCell).join(','));
  }
  return [head.join(','), ...rows].join('\n') + '\n';
}
const icsEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
function foldIcs(line: string): string {
  if (new TextEncoder().encode(line).length <= 75) return line;
  let out = '', cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > 74) { out += cur + '\r\n '; cur = ch; }
    else cur += ch;
  }
  return out + cur;
}
export function expiryIcs(s: State, now = new Date()): { ics: string; events: number; excluded: number } {
  const real = realDocs(s);
  const eligible = real.filter(d => d.status === 'active' && d.expiryState === 'dated' && d.expiryAt
    && calendarDaysTo(d.expiryAt, now) >= 0);
  const stamp = now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SupplierPapers//EN'];
  for (const d of eligible) {
    const day = d.expiryAt!.slice(0, 10).replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${d.id}@supplierpapers`, `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${day}`,
      `SUMMARY:${icsEscape(`Supplier document expires: ${d.supplierName} — ${TYPE_LABEL[d.type]}`)}`,
      `DESCRIPTION:${icsEscape(`Issuer: ${d.issuer || 'unknown'} · Ref: ${d.reference || '—'}. Chase renewal before expiry.`)}`,
      'BEGIN:VALARM', 'TRIGGER:-P30D', 'ACTION:DISPLAY',
      `DESCRIPTION:${icsEscape(`${d.supplierName} ${TYPE_LABEL[d.type]} expires in 30 days`)}`,
      'END:VALARM', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { ics: lines.map(foldIcs).join('\r\n') + '\r\n',
    events: eligible.length, excluded: real.length - eligible.length };
}
export function exportBackup(s: State): string {
  return JSON.stringify({ app: 'supplierpapers', version: 1, exportedAt: nowIso(),
    suppliers: realSuppliers(s), documents: realDocs(s) }, null, 2);
}
export function sanitizeSupplier(raw: any): Supplier | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name ?? '').trim();
  if (!name || looksSecret(name)) return null;
  const clean = (v: unknown) => redactSecrets(String(v ?? '')).text;
  return { id: String(raw.id || uid()), name: clean(name), category: clean(raw.category),
    contact: clean(raw.contact),
    requiredTypes: parseRequired(raw.requiredTypes),
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso(),
    sample: raw.sample === true };
}
export function sanitizeDoc(raw: any): SupplierDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const supplierName = String(raw.supplierName ?? '').trim();
  if (!supplierName || looksSecret(supplierName)) return null;
  const clean = (v: unknown) => redactSecrets(String(v ?? '')).text;
  const expiryAt = parseDate(raw.expiryAt);
  return { id: String(raw.id || uid()), supplierId: String(raw.supplierId || ''),
    supplierName: clean(supplierName), type: parseDocType(raw.type),
    title: clean(raw.title), issuer: clean(raw.issuer), reference: clean(raw.reference),
    issuedAt: parseDate(raw.issuedAt), expiryAt,
    expiryState: expiryAt ? 'dated' : raw.expiryState === 'none' ? 'none' : 'unknown',
    status: ['active', 'superseded', 'expired', 'revoked'].includes(raw.status) ? raw.status : 'unknown',
    source: clean(raw.source || 'backup'), checkedAt: parseDate(raw.checkedAt) ?? nowIso(),
    sample: raw.sample === true };
}
function sanitizeParts(supRaw: any, docRaw: any): State {
  const suppliers = (Array.isArray(supRaw) ? supRaw : []).map(sanitizeSupplier).filter(Boolean) as Supplier[];
  const documents = (Array.isArray(docRaw) ? docRaw : []).map(sanitizeDoc).filter(Boolean) as SupplierDoc[];
  const realS = suppliers.filter(x => !x.sample), realD = documents.filter(x => !x.sample);
  if (realS.length || realD.length) {
    // Ensure every real document's supplier exists.
    for (const d of realD)
      if (!realS.some(s => s.id === d.supplierId || supplierKey(s.name) === supplierKey(d.supplierName)))
        realS.push({ id: d.supplierId || uid(), name: d.supplierName, category: '', contact: '',
          requiredTypes: null, source: 'backup', checkedAt: nowIso() });
    return { suppliers: realS, documents: realD };
  }
  return { suppliers, documents };
}
export function importBackup(text: string): State | null {
  try {
    const data = JSON.parse(text);
    if (!data || (!Array.isArray(data.suppliers) && !Array.isArray(data.documents))) return null;
    return sanitizeParts(data.suppliers, data.documents);
  } catch { return null; }
}
export function sanitizeState(raw: any): State {
  if (!raw || (!Array.isArray(raw.suppliers) && !Array.isArray(raw.documents))) return sampleState();
  const s = sanitizeParts(raw.suppliers, raw.documents);
  return s.suppliers.length || s.documents.length ? s : sampleState();
}

// ---- sample ------------------------------------------------------------------
export function sampleState(now = new Date()): State {
  const at = (d: number) => new Date(now.getTime() + d * DAY).toISOString();
  const sup = (name: string, category: string, contact = 'ops@example.com'): Supplier =>
    ({ id: uid(), name, category, contact, requiredTypes: null, source: 'SAMPLE',
       checkedAt: nowIso(), sample: true });
  const suppliers = [
    sup('SAMPLE Acme Components', 'manufacturing'),
    sup('SAMPLE CloudNine Software', 'software'),
    sup('SAMPLE SwiftFreight', 'logistics', ''),
    sup('SAMPLE MediParts', 'healthcare'),
  ];
  const doc = (s: Supplier, type: DocType, p: Partial<SupplierDoc>): SupplierDoc => ({
    id: uid(), supplierId: s.id, supplierName: s.name, type, title: '', issuer: 'SAMPLE Issuer',
    reference: 'SAMPLE-REF', issuedAt: at(-300), expiryAt: at(200), expiryState: 'dated',
    status: 'active', source: 'SAMPLE', checkedAt: nowIso(), sample: true, ...p,
  });
  const [acme, cloud, swift, medi] = suppliers;
  const documents = [
    // Acme: insurance expired; old superseded insurance must not rescue it; audit missing.
    doc(acme, 'insurance', { expiryAt: at(-15) }),
    doc(acme, 'insurance', { status: 'superseded', expiryAt: at(-400), reference: 'OLD' }),
    doc(acme, 'iso', {}), doc(acme, 'tax', { expiryAt: at(300) }),
    // CloudNine: complete (superseded NDA beside current NDA is fine).
    doc(cloud, 'insurance', {}), doc(cloud, 'nda', { expiryAt: at(400) }),
    doc(cloud, 'nda', { status: 'superseded', expiryAt: at(-30), reference: 'OLD' }),
    doc(cloud, 'tax', {}),
    // SwiftFreight: insurance expiring, tax unknown expiry, audit missing, no contact.
    doc(swift, 'insurance', { expiryAt: at(12) }),
    doc(swift, 'tax', { expiryAt: null, expiryState: 'unknown' }),
    // MediParts: unknown-status audit, rest ok.
    doc(medi, 'insurance', {}), doc(medi, 'iso', {}), doc(medi, 'nda', {}),
    doc(medi, 'audit', { status: 'unknown' }),
  ];
  return { suppliers, documents };
}
