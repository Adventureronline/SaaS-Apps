export type ItemKind = 'control' | 'certification' | 'subprocessor' | 'policy';
export interface TrustItem { id: string; kind: ItemKind; title: string; detail: string; owner: string; status: 'published'|'draft'|'expired'; evidenceUrl: string; expires: string; region: string; }
export const PRESETS = [
  { name: 'GitHub', url: 'https://www.githubstatus.com/api/v2/status.json' },
  { name: 'Cloudflare', url: 'https://www.cloudflarestatus.com/api/v2/status.json' },
  { name: 'OpenAI', url: 'https://status.openai.com/api/v2/status.json' },
  { name: 'Vercel', url: 'https://www.vercel-status.com/api/v2/status.json' },
  { name: 'Discord', url: 'https://discordstatus.com/api/v2/status.json' },
  { name: 'Atlassian', url: 'https://status.atlassian.com/api/v2/status.json' },
];
export const uid = () => Math.random().toString(36).slice(2, 10);
export const esc = (s: string) => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function daysUntil(date: string, now = new Date()): number | null {
  if (!date) return null; const d = new Date(date + 'T00:00:00Z'); if (isNaN(+d)) return null;
  const t = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return Math.round((+d - +t) / 86400000);
}
export function effectiveStatus(i: TrustItem, now = new Date()): string {
  const d = daysUntil(i.expires, now);
  if (d !== null && d < 0) return 'expired';
  return i.status;
}
export interface Finding { level: 'high'|'medium'|'low'; text: string; }
export function findings(items: TrustItem[], now = new Date()): Finding[] {
  const out: Finding[] = [];
  for (const i of items) {
    const d = daysUntil(i.expires, now);
    if (d !== null && d < 0) out.push({ level: 'high', text: `${i.title} expired ${-d}d ago — renew or remove before publishing` });
    else if (d !== null && d <= 30) out.push({ level: 'medium', text: `${i.title} expires in ${d}d` });
    if (i.status === 'published' && !i.evidenceUrl) out.push({ level: 'high', text: `${i.title} is published with no evidence link` });
    if (i.status === 'published' && !i.owner) out.push({ level: 'medium', text: `${i.title} has no owner` });
    if (i.status === 'draft') out.push({ level: 'low', text: `${i.title} is draft — excluded from export` });
  }
  const kinds: ItemKind[] = ['control','certification','subprocessor','policy'];
  for (const k of kinds) if (!items.some(i => i.kind === k && effectiveStatus(i, now) === 'published'))
    out.push({ level: 'medium', text: `No published ${k} — that section will be empty` });
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
export function readiness(items: TrustItem[], now = new Date()): number {
  if (!items.length) return 0;
  const good = items.filter(i => effectiveStatus(i, now) === 'published' && i.evidenceUrl && i.owner).length;
  return Math.round((good / items.length) * 100);
}
export function parseStatus(payload: unknown): { indicator: string; description: string } {
  const p = payload as any; const s = p?.status;
  const ind = typeof s?.indicator === 'string' ? s.indicator.toLowerCase() : 'unknown';
  const known = ['none','minor','major','critical','maintenance'];
  const indicator = known.includes(ind) ? ind : 'unknown';
  return { indicator, description: String(s?.description || (indicator === 'none' ? 'All Systems Operational' : 'No description')) };
}
export function exportHtml(company: string, items: TrustItem[], statuses: Record<string,string> = {}, now = new Date()): string {
  const pub = items.filter(i => effectiveStatus(i, now) === 'published');
  const section = (kind: ItemKind, title: string) => {
    const rows = pub.filter(i => i.kind === kind);
    if (!rows.length) return '';
    return `<section><h2>${title}</h2>${rows.map(i => `<article><h3>${esc(i.title)}</h3><p>${esc(i.detail)}</p><p class="meta">${i.region ? esc(i.region) + ' · ' : ''}${i.expires ? 'Valid to ' + esc(i.expires) + ' · ' : ''}${i.evidenceUrl ? `<a href="${esc(i.evidenceUrl)}">Evidence</a>` : ''}</p></article>`).join('')}</section>`;
  };
  const statusRows = Object.entries(statuses).map(([n, s]) => `<li><strong>${esc(n)}</strong>: ${esc(s)}</li>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(company)} Trust Center</title><style>body{font-family:Georgia,serif;max-width:860px;margin:40px auto;padding:0 20px;color:#173a3a;background:#fbf7ee}h1{color:#0f4c4c}article{background:#fff;border:1px solid #d8cfae;border-radius:12px;padding:16px;margin:12px 0}.meta{color:#6b6250;font-size:14px}a{color:#0f6b6b}</style></head><body><h1>${esc(company)} Trust Center</h1><p>Security, compliance and subprocessor transparency. Generated ${now.toISOString().slice(0,10)} with TrustFolio. Only published, unexpired items are shown.</p>${statusRows ? `<section><h2>Live service status</h2><ul>${statusRows}</ul></section>` : ''}${section('certification','Certifications')}${section('control','Security controls')}${section('policy','Policies')}${section('subprocessor','Subprocessors')}<footer><p>Questions: contact the security team. Evidence available under NDA where linked.</p></footer></body></html>`;
}
export function csvCell(s: string): string {
  const v = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return '"' + v.replace(/"/g, '""') + '"';
}
export function itemsCsv(items: TrustItem[]): string {
  return ['kind,title,detail,owner,status,evidence,expires,region',
    ...items.map(i => [i.kind,i.title,i.detail,i.owner,i.status,i.evidenceUrl,i.expires,i.region].map(csvCell).join(','))].join('\n');
}
const rel = (days: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0,10); };
export function sampleItems(): TrustItem[] {
  return [
    { id: uid(), kind:'certification', title:'SOC 2 Type II (SAMPLE)', detail:'Observation window completed; report available under NDA.', owner:'Security', status:'published', evidenceUrl:'https://example.com/soc2', expires: rel(210), region:'Global' },
    { id: uid(), kind:'certification', title:'ISO 27001 (SAMPLE)', detail:'Certificate scope: SaaS platform and support operations.', owner:'Compliance', status:'published', evidenceUrl:'https://example.com/iso', expires: rel(24), region:'Global' },
    { id: uid(), kind:'control', title:'Encryption in transit & at rest', detail:'TLS 1.2+ everywhere; AES-256 at rest with managed keys rotated annually.', owner:'Platform', status:'published', evidenceUrl:'https://example.com/encryption', expires:'', region:'' },
    { id: uid(), kind:'control', title:'MFA enforced for staff', detail:'Hardware-key or authenticator MFA required for production access.', owner:'IT', status:'published', evidenceUrl:'', expires:'', region:'' },
    { id: uid(), kind:'policy', title:'Incident response policy', detail:'Severity levels, 72h customer notification commitment, postmortems.', owner:'Security', status:'published', evidenceUrl:'https://example.com/ir', expires: rel(150), region:'' },
    { id: uid(), kind:'subprocessor', title:'Cloud hosting provider (SAMPLE)', detail:'Compute and storage for the production platform.', owner:'Platform', status:'published', evidenceUrl:'https://example.com/dpa', expires:'', region:'EU / US' },
    { id: uid(), kind:'subprocessor', title:'Email delivery (SAMPLE)', detail:'Transactional email only; no marketing use of customer data.', owner:'Product', status:'draft', evidenceUrl:'', expires:'', region:'US' },
    { id: uid(), kind:'certification', title:'Old penetration test (SAMPLE)', detail:'Annual third-party pentest summary.', owner:'Security', status:'published', evidenceUrl:'https://example.com/pentest', expires: rel(-12), region:'Global' },
  ];
}
