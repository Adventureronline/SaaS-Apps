export type Grant = {
  id: string
  app: string
  email: string
  name: string
  role: string
  admin: boolean
  mfa: boolean
  external: boolean
  employment: string
  lastLogin: string
  /** False when the source export has no last-login column (Slack member list,
   *  GitHub org report): unknown must not be reported as "never logged in". */
  lastLoginKnown?: boolean
  review: string
  /** True only for the built-in demo dataset, so the UI can label and clear it. */
  sample?: boolean
}
export type Finding = { id: string; kind: string; severity: 'high' | 'medium' | 'low'; detail: string; grantId: string }

const DAY = 864e5
const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/** Parse a date string; returns null for empty/invalid instead of NaN dates. */
export function parseDate(value: string): Date | null {
  const s = (value || '').trim()
  // Export spellings of "never": Google "Never signed in"/"Hasn't signed in",
  // AWS credential report "no_information"/"N/A", Google API epoch 1970-01-01.
  if (!s || /^(never|hasn'?t signed in|no_information|n\/a|none|-)$/i.test(s) || s.startsWith('1970-01-01')) return null
  // Unix epoch seconds/milliseconds (some API-derived exports).
  if (/^\d{10}(\.\d+)?$/.test(s) || /^\d{13}$/.test(s)) {
    const d = new Date(s.length >= 13 ? +s : +s * 1000)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
  // "Dec 24, 2026, 9:15 AM" (Google) and "24 Dec 2026" — parsed as UTC so the
  // calendar day never shifts with the viewer's timezone.
  const mdyName = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/)
  const dmyName = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{4})/)
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const num = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  let ymd: [number, number, number] | null = null
  if (iso) ymd = [+iso[1], +iso[2], +iso[3]]
  else if (mdyName && months[mdyName[1].slice(0, 3).toLowerCase()]) ymd = [+mdyName[3], months[mdyName[1].slice(0, 3).toLowerCase()], +mdyName[2]]
  else if (dmyName && months[dmyName[2].slice(0, 3).toLowerCase()]) ymd = [+dmyName[3], months[dmyName[2].slice(0, 3).toLowerCase()], +dmyName[1]]
  else if (num) {
    const a = +num[1]; const b = +num[2]
    // DD/MM/YYYY by default, but 12/24/2026 can only be US MM/DD/YYYY.
    ymd = a <= 12 && b > 12 ? [+num[3], a, b] : [+num[3], b, a]
  }
  if (!ymd) {
    const d = new Date(s)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2]))
  // Reject overflow dates like 2026-02-31 that Date silently rolls forward.
  if (d.getUTCFullYear() !== ymd[0] || d.getUTCMonth() + 1 !== ymd[1] || d.getUTCDate() !== ymd[2]) return null
  return d
}

/** Normalise any recognised date to YYYY-MM-DD; invalid dates become ''. */
export const normalizeDate = (value: string): string => {
  const d = parseDate(value)
  return d ? isoDay(d) : ''
}

/** Whole days since a date. Empty/invalid = 9999 (never), future dates clamp to 0. */
export function daysSince(d: string, now = new Date()): number {
  const parsed = parseDate(d)
  if (!parsed) return 9999
  return Math.max(0, Math.floor((now.getTime() - parsed.getTime()) / DAY))
}

export function findings(g: Grant[], now = new Date()): Finding[] {
  const out: Finding[] = []
  for (const x of g) {
    if (x.employment === 'leaver')
      out.push({ id: x.id + '-leaver', kind: 'Leaver still has access', severity: 'high', detail: `${x.email} left but still in ${x.app} (${x.role}) — revoke today`, grantId: x.id })
    if (x.employment === 'deactivated')
      out.push({ id: x.id + '-deactivated', kind: 'Deactivated/suspended account', severity: 'low', detail: `${x.email} is deactivated/suspended in ${x.app} — cannot sign in; delete or archive to close the record`, grantId: x.id })
    if (x.employment === 'invited')
      out.push({ id: x.id + '-invited', kind: 'Pending invite', severity: 'low', detail: `${x.email} was invited to ${x.app} but has not accepted yet — no access until they do; withdraw stale invites`, grantId: x.id })
    const inactive = x.employment === 'deactivated' || x.employment === 'invited'
    if (!inactive && x.admin && !x.mfa)
      out.push({ id: x.id + '-mfa', kind: 'Admin without MFA', severity: 'high', detail: `${x.email} is ${x.app} admin (${x.role}), no MFA`, grantId: x.id })
    else if (!inactive && !x.mfa)
      out.push({ id: x.id + '-mfa2', kind: 'No MFA', severity: 'medium', detail: `${x.email} in ${x.app} has no MFA`, grantId: x.id })
    if (x.lastLogin && !parseDate(x.lastLogin))
      out.push({ id: x.id + '-baddate', kind: 'Invalid last-login date', severity: 'low', detail: `${x.email} in ${x.app} has an unreadable last-login date (“${x.lastLogin}”) — re-export or fix it`, grantId: x.id })
    else if (!inactive && x.lastLogin && parseDate(x.lastLogin)!.getTime() - now.getTime() > DAY)
      out.push({ id: x.id + '-future', kind: 'Future last-login date', severity: 'low', detail: `${x.email} in ${x.app} has a last-login date in the future (${x.lastLogin}) — check the export/clock`, grantId: x.id })
    else if (!inactive && x.lastLoginKnown !== false && daysSince(x.lastLogin, now) > 90)
      out.push({
        id: x.id + '-dormant',
        kind: 'Dormant 90d+',
        severity: x.admin ? 'high' : 'medium',
        detail: x.lastLogin
          ? `${x.email} last logged in ${daysSince(x.lastLogin, now)} days ago (${x.lastLogin}) in ${x.app}`
          : `${x.email} has never logged in to ${x.app}`,
        grantId: x.id,
      })
    if (!inactive && x.external)
      out.push({ id: x.id + '-ext', kind: 'External user', severity: x.admin ? 'high' : 'low', detail: `${x.email} is external in ${x.app} (${x.role}) — confirm the engagement is still active`, grantId: x.id })
  }
  const byApp: Record<string, number> = {}
  g.filter((x) => x.admin && x.employment !== 'deactivated' && x.employment !== 'invited').forEach((x) => (byApp[x.app] = (byApp[x.app] || 0) + 1))
  for (const [app, n] of Object.entries(byApp))
    if (n > 3) out.push({ id: app + '-sprawl', kind: 'Admin sprawl', severity: 'medium', detail: `${app} has ${n} admins — trim to ≤3`, grantId: '' })
  const rank = { high: 0, medium: 1, low: 2 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.kind.localeCompare(b.kind))
}

/** Split CSV text into rows of cells, honouring quoted commas, "" escapes and CRLF.
 *  Delimiter is auto-detected from the header line (comma, semicolon or tab —
 *  European Excel exports use semicolons). */
export function splitCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '')
  const headerLine = src.split(/\r?\n/, 1)[0] || ''
  const counts = [',', ';', '\t'].map((d) => headerLine.split(d).length - 1)
  const delim = [',', ';', '\t'][counts.indexOf(Math.max(...counts))]
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else cell += ch
    } else if (ch === '"' && cell.trim() === '') { cell = ''; quoted = true }
    else if (ch === delim) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  return rows
}

const truthy = (v: string) => {
  const t = (v || '').trim()
  if (/^(no|not|non|never|false|disabled|unenrolled|unprotected)\b/i.test(t)) return false
  // "Enabled (SMS)", "Registered", "Enforced", "MFA enabled" all mean MFA is on.
  return /^(yes|true|1|enabled|on|y|enrolled|protected|registered|enforced)\b/i.test(t) || /\b(enabled|enrolled|protected)$/i.test(t)
}
export const isAdminRole = (role: string) =>
  !/\b(non|not|no)[- ]?admin/i.test(role || '') && /admin|owner|superuser|root/i.test(role || '')
const grantKey = (g: Pick<Grant, 'app' | 'email'>) => `${g.app.trim().toLowerCase()}|${g.email.trim().toLowerCase()}`

/**
 * Parse a real admin-console users export. Header variants recognised include:
 * - Slack member list: username,email,status,billing-active,has-2fa,has-sso,userid,
 *   fullname,displayname,expiration-timestamp (status carries the role:
 *   Workspace Admin/Owner, Multi-/Single-Channel Guest, Deactivated, Bot;
 *   no last-login column, so dormancy is unknown, not "never")
 * - Slack analytics: email_address,account_type,last_active_date (one row per day)
 * - Google Workspace download: First Name,Last Name,Email Address,Status,
 *   Last sign-in,2-Step Verification enrollment (+ Accounts/Security reports:
 *   User,User account status,2-Step Verification protection)
 * - GitHub org/enterprise membership report: login,name,role,2fa_enabled
 *   (login-based, often no email and no last-login column; saml_name_id used
 *   as the identity when present)
 * - Microsoft 365 / Entra: User principal name,Display name,Account enabled,MFA status
 * - Okta: login,email,firstName,lastName,status (DEPROVISIONED/SUSPENDED/STAGED)
 * - AWS IAM credential report: user,arn,password_last_used,mfa_active
 *   ("no_information"/"N/A" mean never / not applicable)
 * Identity is stored in `email` even when it is a login with no "@".
 */
export function parseCsv(text: string, app: string): Grant[] {
  const rows = splitCsv(text)
  if (rows.length < 2) return []
  // Normalise headers: "Email Address [Required]" -> email_address_required,
  // "has-2fa" -> has_2fa, "2-Step Verification enrollment" -> 2_step_verification_enrollment
  const h = rows[0].map((s) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''))
  // Alias priority order matters (never pick Recovery Email over Email Address).
  const ix = (...aliases: string[]) => {
    for (const a of aliases) {
      const i = h.findIndex((x) => x === a || x.startsWith(a + '_required'))
      if (i >= 0) return i
    }
    return -1
  }
  const ei = ix('email', 'email_address', 'primary_email', 'user_email', 'user_principal_name', 'upn', 'saml_name_id', 'verified_email', 'account_email')
  const idi = ei >= 0 ? ei : ix('login', 'username', 'user', 'user_name', 'account')
  const ni = ix('name', 'full_name', 'fullname', 'display_name', 'displayname')
  const fni = ix('first_name', 'firstname')
  const lni = ix('last_name', 'lastname')
  const ri = ix('role', 'account_type', 'permission', 'permissions', 'access_level', 'membership_role', 'user_type')
  const mi = ix(
    'mfa', 'mfa_active', 'mfa_enabled', 'has_2fa', '2fa', '2fa_enabled', 'two_factor_enabled',
    'two_factor_authentication', '2_step_verification_enrollment', '2_step_verification_protection',
    'enrolled_in_2sv', 'is_enrolled_in_2sv', '2sv_enrolled', 'mfa_status', 'multifactor_authentication', 'multi_factor_authentication_status',
  )
  const li = ix(
    'last_login', 'last_sign_in', 'last_sign_in_time', 'last_login_time', 'lastlogin',
    'last_active_date', 'last_active', 'last_seen', 'password_last_used',
  )
  const si = ix('status', 'user_account_status', 'account_status', 'employment', 'employment_status')
  const ai = ix('app', 'application', 'service')
  const xi = ix('external', 'is_external', 'guest', 'outside_collaborator', 'is_outside_collaborator')
  const accountEnabled = ix('account_enabled', 'is_enabled')
  const adminFlag = ix('is_admin', 'admin', 'is_super_admin', 'super_admin', 'delegated_admin', 'is_delegated_admin')
  if (idi < 0) return []
  const byKey = new Map<string, Grant>()
  for (const c of rows.slice(1)) {
    const email = (c[idi] || '').trim().toLowerCase()
    if (!email || /\s/.test(email)) continue
    if (ei >= 0 && !email.includes('@')) continue // email column present but row has none
    const status = si >= 0 ? (c[si] || '').trim() : ''
    if (/^bot$/i.test(status)) continue // Slack bots are not people to review
    // Slack puts the role in `status`; other exports use a role column.
    let role = ((ri >= 0 && c[ri]) || '').trim()
    if (!role && /admin|owner|guest|member/i.test(status)) role = status
    if (!role && adminFlag >= 0 && (truthy(c[adminFlag] || '') || isAdminRole(c[adminFlag] || '')))
      role = /super/.test(h[adminFlag]) || /super/i.test(c[adminFlag] || '') ? 'Super Admin' : 'Admin'
    if (!role) role = 'member'
    const grantApp = ((ai >= 0 && c[ai]) || app).trim() || app
    const employment = /leaver|left|terminated|departed|offboarded|former|ex[- ]employee/i.test(status)
      ? 'leaver'
      : /deactivated|suspended|archived|blocked|disabled|deprovisioned|deleted|removed/i.test(status) ||
          (accountEnabled >= 0 && /^(false|no|0)$/i.test((c[accountEnabled] || '').trim()))
        ? 'deactivated'
        : /invited|pending|staged/i.test(status)
          ? 'invited'
          : 'active'
    const name =
      (ni >= 0 ? (c[ni] || '').trim() : '') ||
      [fni >= 0 ? (c[fni] || '').trim() : '', lni >= 0 ? (c[lni] || '').trim() : ''].filter(Boolean).join(' ')
    const grant: Grant = {
      id: `imp-${grantKey({ app: grantApp, email }).replace(/[^a-z0-9]+/g, '-')}`,
      app: grantApp,
      email,
      name,
      role,
      admin: isAdminRole(role),
      mfa: mi >= 0 ? truthy(c[mi] || '') : false,
      external: (xi >= 0 && (truthy(c[xi] || '') || /^external/i.test((c[xi] || '').trim()))) || /guest|external/i.test(role),
      employment,
      lastLogin: li >= 0 ? normalizeDate(c[li] || '') : '',
      lastLoginKnown: li >= 0,
      review: 'pending',
    }
    // Duplicate rows (Slack analytics is one row per person per day): keep the
    // row with the latest last-login, otherwise the last row wins.
    const prev = byKey.get(grantKey(grant))
    if (!prev || grant.lastLogin >= prev.lastLogin) byKey.set(grantKey(grant), grant)
  }
  return [...byKey.values()]
}

/**
 * Merge imported grants into existing ones, deduped by app + email.
 * Re-importing refreshes role/MFA/last-login but keeps the existing id and
 * review decision, so an access review survives a fresh CSV export.
 */
export function mergeGrants(existing: Grant[], incoming: Grant[]): { grants: Grant[]; added: number; updated: number } {
  const byKey = new Map(existing.map((g) => [grantKey(g), g]))
  let added = 0
  let updated = 0
  for (const g of incoming) {
    const prev = byKey.get(grantKey(g))
    if (prev) {
      byKey.set(grantKey(g), {
        ...g,
        id: prev.id,
        review: prev.review,
        name: g.name || prev.name,
        // A re-import from an export with no last-login column must not erase
        // dormancy evidence gathered from an earlier, richer export.
        ...(g.lastLoginKnown === false && prev.lastLogin
          ? { lastLogin: prev.lastLogin, lastLoginKnown: true }
          : {}),
        sample: prev.sample && g.sample ? true : undefined,
      })
      updated++
    } else {
      byKey.set(grantKey(g), g)
      added++
    }
  }
  return { grants: [...byKey.values()], added, updated }
}

/** Validate/coerce grants restored from a JSON backup or local storage. */
export function sanitizeGrants(value: unknown): Grant[] | null {
  if (!Array.isArray(value)) return null
  const out: Grant[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const email = String(r.email || '').trim().toLowerCase()
    const app = String(r.app || '').trim()
    if (!email || !app) continue
    const role = String(r.role || 'member')
    out.push({
      id: String(r.id || `imp-${grantKey({ app, email }).replace(/[^a-z0-9]+/g, '-')}`),
      app,
      email,
      name: String(r.name || ''),
      role,
      admin: typeof r.admin === 'boolean' ? r.admin : isAdminRole(role),
      mfa: r.mfa === true,
      external: r.external === true,
      employment: ['leaver','deactivated','invited'].includes(String(r.employment)) ? String(r.employment) : 'active',
      lastLogin: normalizeDate(String(r.lastLogin || '')),
      lastLoginKnown: r.lastLoginKnown !== false,
      review: ['approved', 'revoke'].includes(String(r.review)) ? String(r.review) : 'pending',
      ...(r.sample === true ? { sample: true } : {}),
    })
  }
  const merged = mergeGrants([], out).grants
  const seen = new Set<string>()
  for (const g of merged) {
    if (seen.has(g.id)) g.id = `imp-${grantKey(g).replace(/[^a-z0-9]+/g, '-')}-${seen.size}`
    seen.add(g.id)
  }
  return merged
}

export const guard = (s: string) => (/^\s*[=+\-@|]/.test(s) || /^[\t\r]/.test(s) ? "'" + s : s)
const csvCell = (v: unknown) => {
  const s = guard(String(v))
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}
export function reviewCsv(g: Grant[]): string {
  return [
    'app,email,name,role,admin,mfa,external,employment,last_login,review_decision',
    ...g.map((x) => [x.app, x.email, x.name, x.role, x.admin, x.mfa, x.external, x.employment, x.lastLogin, x.review].map(csvCell).join(',')),
  ].join('\n')
}

export function filterGrants(g: Grant[], query: string, app: string): Grant[] {
  const q = query.trim().toLowerCase()
  return g.filter(
    (x) =>
      (app === 'All apps' || x.app === app) &&
      (!q || `${x.email} ${x.name} ${x.app} ${x.role} ${x.employment}${x.admin ? ' admin' : ''}${x.external ? ' external guest' : ''}${x.mfa ? ' mfa' : ' no-mfa no mfa'}`.toLowerCase().includes(q)),
  )
}

/**
 * Built-in SAMPLE dataset: 14 fictional grants across six SaaS apps.
 * Last-login dates are relative to `now`, so the demo never goes stale —
 * the leaver is always ~140 days dormant, the agency admin ~115, and so on.
 */
export function sampleGrants(now = new Date()): Grant[] {
  const daysAgo = (n: number) => isoDay(new Date(now.getTime() - n * DAY))
  const rows: Array<[string, string, string, string, boolean, boolean, string, number]> = [
    // app, email, name, role, mfa, external, employment, lastLoginDaysAgo
    ['Slack', 'priya.nair@northwind.example', 'Priya Nair', 'Workspace Admin', true, false, 'active', 1],
    ['Slack', 'rahul.verma@northwind.example', 'Rahul Verma', 'Member', false, false, 'leaver', 140],
    ['Slack', 'meera.iyer@northwind.example', 'Meera Iyer', 'Workspace Admin', true, false, 'active', 3],
    ['Slack', 'arjun.rao@northwind.example', 'Arjun Rao', 'Workspace Admin', false, false, 'active', 6],
    ['Slack', 'sana.khan@northwind.example', 'Sana Khan', 'Workspace Admin', true, false, 'active', 12],
    ['GitHub', 'dev@brightagency.example', 'Bright Agency Dev', 'Organization Owner', false, true, 'active', 115],
    ['GitHub', 'kavya.menon@northwind.example', 'Kavya Menon', 'Member', true, false, 'active', 2],
    ['GitHub', 'tom.becker@northwind.example', 'Tom Becker', 'Member', true, false, 'active', 97],
    ['Google Workspace', 'ops@northwind.example', 'IT Operations', 'Super Admin', true, false, 'active', 0],
    ['Google Workspace', 'finance@northwind.example', 'Finance Team', 'Admin', true, false, 'active', 45],
    ['Notion', 'intern@northwind.example', 'Design Intern', 'Member', false, false, 'active', 4],
    ['AWS', 'cloud@northwind.example', 'Cloud Platform', 'AdministratorAccess', true, false, 'active', 1],
    ['AWS', 'contractor@brightagency.example', 'Cloud Contractor', 'ReadOnlyAccess', true, true, 'active', 210],
    ['Stripe', 'billing@northwind.example', 'Billing Lead', 'Administrator', false, false, 'active', 8],
  ]
  return rows.map(([app, email, name, role, mfa, external, employment, ago], i) => ({
    id: 'sample-' + (i + 1),
    app,
    email,
    name,
    role,
    admin: isAdminRole(role) || role === 'AdministratorAccess',
    mfa,
    external,
    employment,
    lastLogin: daysAgo(ago),
    review: 'pending',
    sample: true,
  }))
}

/** Back-compat snapshot of the sample data, generated at load time. */
export const sample: Grant[] = sampleGrants()
