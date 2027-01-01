export type TriState = boolean | null // null = unknown: absence is never a failure

export type Grant = {
  id: string
  app: string
  email: string
  name: string
  role: string // '' = unknown (export had no role/status column)
  admin: TriState
  mfa: TriState
  external: TriState
  /** active | leaver | deactivated | invited | revoked | unknown */
  employment: string
  lastLogin: string
  /** False when the source export has no last-login column (Slack member list,
   *  GitHub org report): unknown must not be reported as "never logged in". */
  lastLoginKnown?: boolean
  review: string
  /** True only for the built-in demo dataset, so the UI can label and clear it. */
  sample?: boolean
  /** Provenance: where this grant came from and when it was imported. */
  source?: string
  importedAt?: string
  /** Accepted-risk exception: findings are suppressed until this date
   *  (inclusive), then reappear. Invalid/missing expiry never suppresses. */
  exceptionReason?: string
  exceptionUntil?: string
  /** How an HR leaver matched this grant: email (primary) or name (lower confidence). */
  leaverMatch?: 'email' | 'name' | ''
  terminationDate?: string
}

export type Leaver = {
  id: string
  email: string
  name: string
  terminationDate: string // '' = unknown
  source?: string
  importedAt?: string
  sample?: boolean
}

export type Finding = {
  id: string
  kind: string
  severity: 'high' | 'medium' | 'low'
  detail: string
  grantId: string
  sample?: boolean
  confidence?: 'email' | 'name'
}

const DAY = 864e5
const isoDay = (d: Date) => d.toISOString().slice(0, 10)
export const todayIso = (now = new Date()) => isoDay(now)

/** Parse a date string; returns null for empty/invalid instead of NaN dates. */
export function parseDate(value: string): Date | null {
  const s = (value || '').trim()
  if (!s || /^(never|hasn'?t signed in|no_information|n\/a|none|unknown|-)$/i.test(s) || s.startsWith('1970-01-01')) return null
  if (/^\d{10}(\.\d+)?$/.test(s) || /^\d{13}$/.test(s)) {
    const d = new Date(s.length >= 13 ? +s : +s * 1000)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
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
    ymd = a <= 12 && b > 12 ? [+num[3], a, b] : [+num[3], b, a]
  }
  if (!ymd) {
    const d = new Date(s)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2]))
  if (d.getUTCFullYear() !== ymd[0] || d.getUTCMonth() + 1 !== ymd[1] || d.getUTCDate() !== ymd[2]) return null
  return d
}

export const normalizeDate = (value: string): string => {
  const d = parseDate(value)
  return d ? isoDay(d) : ''
}

export function daysSince(d: string, now = new Date()): number {
  const parsed = parseDate(d)
  if (!parsed) return 9999
  return Math.max(0, Math.floor((now.getTime() - parsed.getTime()) / DAY))
}

/** Tri-state boolean from export spellings. Blank / n/a / unrecognised = null
 *  (unknown), NEVER false — a missing MFA column is not a "No MFA" finding. */
export function parseBool(value: string): TriState {
  const t = (value || '').trim().toLowerCase()
  if (!t || /^(n\/a|na|unknown|none|-|not applicable|not available)$/.test(t)) return null
  if (/^(no|not|non|never|false|disabled|unenrolled|unprotected|off|0)\b/.test(t)) return false
  if (/\b(not|never|no)\s+(enabled|enrolled|registered|protected|active)\b/.test(t)) return false
  if (/^(yes|true|1|enabled|on|y|enrolled|protected|registered|enforced|active)\b/.test(t)) return true
  if (/\b(enabled|enrolled|protected|registered|enforced)$/.test(t)) return true
  if (/\b(disabled|unenrolled|unprotected)$/.test(t)) return false
  return null
}

export const isAdminRole = (role: string) =>
  !/\b(non|not|no)[- ]?admin/i.test(role || '') &&
  /admin|owner|superuser|root|maintainer|sysadmin/i.test(role || '')

const grantKey = (g: Pick<Grant, 'app' | 'email'>) => `${g.app.trim().toLowerCase()}|${g.email.trim().toLowerCase()}`
const normName = (s: string) => (s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Exception state for a grant: active (suppress), expired (reappears), invalid
 *  (expiry present but unreadable — never suppresses), or none. */
export function exceptionState(g: Grant, now = new Date()): 'active' | 'expired' | 'invalid' | 'none' {
  const raw = (g.exceptionUntil || '').trim()
  if (!raw && !(g.exceptionReason || '').trim()) return 'none'
  const until = normalizeDate(raw)
  if (!until) return 'invalid'
  return until >= isoDay(now) ? 'active' : 'expired'
}

/**
 * Findings, fix order. Rules that protect against false findings:
 * - missing MFA/external/admin/employment/last-login = unknown, not a finding;
 * - a leaver gets ONLY the leaver finding (no duplicate MFA/dormant/external,
 *   and leavers do not count toward admin sprawl);
 * - deactivated/invited get one low note; revoked gets none (access is gone);
 * - an unexpired accepted-risk exception suppresses a grant's findings into
 *   the separate suppressed list; on expiry they reappear.
 */
export function auditFindings(g: Grant[], now = new Date()): { active: Finding[]; suppressed: Finding[] } {
  const active: Finding[] = []
  const suppressed: Finding[] = []
  const push = (x: Grant, f: Finding) => {
    if (x.sample) f.sample = true
    if (exceptionState(x, now) === 'active') {
      suppressed.push({ ...f, detail: `${f.detail} [accepted risk until ${normalizeDate(x.exceptionUntil || '')}${x.exceptionReason ? `: ${x.exceptionReason}` : ''}]` })
    } else {
      if (exceptionState(x, now) === 'expired')
        f.detail += ` [exception expired ${normalizeDate(x.exceptionUntil || '')} — finding is back]`
      active.push(f)
    }
  }
  for (const x of g) {
    if (x.employment === 'revoked') continue // inverse: revoked access is not flagged
    if (x.employment === 'leaver') {
      const nameMatch = x.leaverMatch === 'name'
      push(x, {
        id: x.id + '-leaver',
        kind: 'Leaver still has access',
        severity: nameMatch ? 'medium' : 'high',
        detail:
          `${x.email} left${x.terminationDate ? ` (${x.terminationDate})` : ''} but still in ${x.app} (${x.role || 'role unknown'}) — revoke today` +
          (nameMatch ? ' [matched by name only — lower confidence, verify identity first]' : ''),
        grantId: x.id,
        ...(nameMatch ? { confidence: 'name' as const } : x.leaverMatch === 'email' ? { confidence: 'email' as const } : {}),
      })
      continue // primary only: no MFA/dormant/external pile-up for leavers
    }
    if (x.employment === 'deactivated') {
      push(x, { id: x.id + '-deactivated', kind: 'Deactivated/suspended account', severity: 'low', detail: `${x.email} is deactivated/suspended in ${x.app} — cannot sign in; delete or archive to close the record`, grantId: x.id })
      continue
    }
    if (x.employment === 'invited') {
      push(x, { id: x.id + '-invited', kind: 'Pending invite', severity: 'low', detail: `${x.email} was invited to ${x.app} but has not accepted yet — no access until they do; withdraw stale invites`, grantId: x.id })
      continue
    }
    // active or employment unknown: flag only what is actually known.
    if (x.mfa === false) {
      if (x.admin === true)
        push(x, { id: x.id + '-mfa', kind: 'Admin without MFA', severity: 'high', detail: `${x.email} is ${x.app} admin (${x.role}), no MFA`, grantId: x.id })
      else
        push(x, { id: x.id + '-mfa2', kind: 'No MFA', severity: 'medium', detail: `${x.email} in ${x.app} has no MFA${x.admin === null ? ' (role unknown — export had no role column)' : ''}`, grantId: x.id })
    }
    if (x.lastLogin && !parseDate(x.lastLogin))
      push(x, { id: x.id + '-baddate', kind: 'Invalid last-login date', severity: 'low', detail: `${x.email} in ${x.app} has an unreadable last-login date (“${x.lastLogin}”) — re-export or fix it`, grantId: x.id })
    else if (x.lastLogin && parseDate(x.lastLogin)!.getTime() - now.getTime() > DAY)
      push(x, { id: x.id + '-future', kind: 'Future last-login date', severity: 'low', detail: `${x.email} in ${x.app} has a last-login date in the future (${x.lastLogin}) — check the export/clock`, grantId: x.id })
    else if (x.lastLoginKnown !== false && daysSince(x.lastLogin, now) > 90)
      push(x, {
        id: x.id + '-dormant',
        kind: 'Dormant 90d+',
        severity: x.admin === true ? 'high' : 'medium',
        detail: x.lastLogin
          ? `${x.email} last logged in ${daysSince(x.lastLogin, now)} days ago (${x.lastLogin}) in ${x.app}`
          : `${x.email} has never logged in to ${x.app}`,
        grantId: x.id,
      })
    if (x.external === true)
      push(x, { id: x.id + '-ext', kind: 'External user', severity: x.admin === true ? 'high' : 'low', detail: `${x.email} is external in ${x.app} (${x.role || 'role unknown'}) — confirm the engagement is still active`, grantId: x.id })
  }
  // Admin sprawl: real and sample counted separately; leavers/deactivated/
  // invited/revoked admins never inflate it.
  const byApp: Record<string, { n: number; sample: boolean; app: string }> = {}
  for (const x of g) {
    if (x.admin !== true || ['deactivated', 'invited', 'revoked', 'leaver'].includes(x.employment)) continue
    const k = `${x.sample ? 'sample' : 'real'}|${x.app}`
    byApp[k] = byApp[k] || { n: 0, sample: !!x.sample, app: x.app }
    byApp[k].n++
  }
  for (const { n, sample, app } of Object.values(byApp))
    if (n > 3)
      active.push({ id: `${sample ? 'sample-' : ''}${app}-sprawl`, kind: 'Admin sprawl', severity: 'medium', detail: `${app} has ${n} admins — trim to ≤3`, grantId: '', ...(sample ? { sample: true } : {}) })
  const rank = { high: 0, medium: 1, low: 2 }
  const sort = (a: Finding, b: Finding) => rank[a.severity] - rank[b.severity] || a.kind.localeCompare(b.kind)
  return { active: active.sort(sort), suppressed: suppressed.sort(sort) }
}

export const findings = (g: Grant[], now = new Date()): Finding[] => auditFindings(g, now).active

/** Unknowns counted separately — never folded into pass/fail finding counts. */
export function unknownCounts(g: Grant[], now = new Date()) {
  const live = g.filter((x) => !['revoked', 'deactivated', 'invited', 'leaver'].includes(x.employment))
  return {
    mfa: live.filter((x) => x.mfa === null).length,
    lastLogin: live.filter((x) => x.lastLoginKnown === false).length,
    employment: g.filter((x) => x.employment === 'unknown').length,
    external: live.filter((x) => x.external === null).length,
    admin: live.filter((x) => x.admin === null).length,
    exceptionInvalid: g.filter((x) => exceptionState(x, now) === 'invalid').length,
    grantsWithUnknown: live.filter(
      (x) => x.mfa === null || x.lastLoginKnown === false || x.employment === 'unknown' || x.external === null || x.admin === null,
    ).length,
  }
}

/** Real vs SAMPLE kept apart in every count. */
export function auditSummary(g: Grant[], now = new Date()) {
  const { active, suppressed } = auditFindings(g, now)
  const sev = (list: Finding[]) => ({
    high: list.filter((x) => x.severity === 'high').length,
    medium: list.filter((x) => x.severity === 'medium').length,
    low: list.filter((x) => x.severity === 'low').length,
    total: list.length,
  })
  const real = g.filter((x) => !x.sample)
  const sample = g.filter((x) => x.sample)
  return {
    realGrants: real.length,
    sampleGrants: sample.length,
    realFindings: sev(active.filter((x) => !x.sample)),
    sampleFindings: sev(active.filter((x) => x.sample)),
    suppressed: suppressed.length,
    suppressedReal: suppressed.filter((x) => !x.sample).length,
    unknown: unknownCounts(real, now),
    unknownSample: unknownCounts(sample, now),
    adminsReal: real.filter((x) => x.admin === true && !['deactivated', 'invited', 'revoked', 'leaver'].includes(x.employment)).length,
    appsReal: new Set(real.map((x) => x.app)).size,
  }
}

export function reviewProgress(g: Grant[], dueDate = '', now = new Date()) {
  const total = g.length
  const reviewed = g.filter((x) => x.review !== 'pending' || x.employment === 'revoked').length
  const pct = total ? Math.round((reviewed / total) * 100) : null // empty = unknown, not 0%
  const due = normalizeDate(dueDate)
  const status = !due ? 'unknown' : pct === 100 ? 'complete' : due < isoDay(now) ? 'overdue' : due === isoDay(now) ? 'due-today' : 'upcoming'
  return { reviewed, total, pct, dueDate: due, status, daysLeft: due ? Math.round((parseDate(due)!.getTime() - parseDate(isoDay(now))!.getTime()) / DAY) : null }
}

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

const normHeaders = (row: string[]) =>
  row.map((s) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''))
const aliasIx = (h: string[]) => (...aliases: string[]) => {
  for (const a of aliases) {
    const i = h.findIndex((x) => x === a || x.startsWith(a + '_required'))
    if (i >= 0) return i
  }
  return -1
}

/** Recognise known admin-console / HR export shapes for provenance labelling. */
export function detectExportFormat(headers: string[]): string {
  const h = new Set(normHeaders(headers))
  const has = (...xs: string[]) => xs.some((x) => h.has(x))
  if (has('access_level') && has('username')) return 'GitLab export'
  if (has('termination_date', 'termination', 'last_working_day', 'separation_date') && has('work_email', 'email_work', 'employee_number', 'employee_id', 'worker'))
    return has('worker', 'email_work') ? 'Workday leaver export' : 'BambooHR leaver export'
  if (has('product_access', 'jira_groups') || (has('groups') && has('last_seen', 'last_active'))) return 'Atlassian export'
  if (has('profile') && has('username', 'user_license', 'last_login_date')) return 'Salesforce export'
  if (has('user_type') && has('last_login_time', 'meeting_license', 'role')) return 'Zoom export'
  if (has('has_2fa')) return 'Slack member list'
  if (has('email_address') && has('account_type', 'last_active_date')) return 'Slack analytics'
  if (has('2_step_verification_enrollment', '2_step_verification_protection')) return 'Google Workspace export'
  if (has('2fa_enabled', 'outside_collaborator')) return 'GitHub membership report'
  if (has('user_principal_name', 'mfa_status')) return 'Microsoft 365 / Entra export'
  if (has('mfa_active', 'password_last_used')) return 'AWS IAM credential report'
  if (has('firstname', 'first_name') && has('status') && has('login')) return 'Okta export'
  return 'CSV import'
}

export type ImportOpts = { source?: string; importedAt?: string; now?: Date }

/**
 * Parse a real admin-console users export. Recognised shapes include Slack
 * (member list + analytics), Google Workspace, GitHub, Microsoft 365/Entra,
 * Okta, AWS IAM, GitLab (access_level Owner/Maintainer/Developer…), Atlassian
 * (groups/product access, last seen), Salesforce (Profile = System
 * Administrator, Last Login Date, Active) and Zoom (Role, User Type,
 * Last Login Time), plus generic email/name/role/mfa/last_login/status.
 * A column that is absent (or a blank/unrecognised cell) yields unknown
 * (null / 'unknown'), never a false value.
 */
export function parseCsv(text: string, app: string, opts: ImportOpts = {}): Grant[] {
  const rows = splitCsv(text)
  if (rows.length < 2) return []
  const h = normHeaders(rows[0])
  const ix = aliasIx(h)
  const ei = ix('email', 'email_address', 'work_email', 'email_work', 'primary_email', 'user_email', 'user_principal_name', 'upn', 'saml_name_id', 'verified_email', 'account_email', 'business_email')
  const idi = ei >= 0 ? ei : ix('login', 'username', 'user_name', 'user', 'account')
  const ni = ix('name', 'full_name', 'fullname', 'display_name', 'displayname', 'employee_name', 'legal_name', 'worker')
  const fni = ix('first_name', 'firstname')
  const lni = ix('last_name', 'lastname')
  const ri = ix('role', 'access_level', 'profile', 'account_type', 'permission', 'permissions', 'access_level_name', 'membership_role', 'product_access', 'groups', 'group', 'user_type')
  const mi = ix(
    'mfa', 'mfa_active', 'mfa_enabled', 'mfa_enrolled', 'is_mfa_enabled', 'has_2fa', '2fa', '2fa_enabled', '2fa_status',
    'two_factor', 'two_factor_enabled', 'two_factor_authentication', 'two_step_verification',
    '2_step_verification_enrollment', '2_step_verification_protection', 'enrolled_in_2sv', 'is_enrolled_in_2sv',
    '2sv_enrolled', 'mfa_status', 'multifactor_authentication', 'multi_factor_authentication_status',
  )
  const li = ix(
    'last_login', 'last_login_date', 'last_login_time', 'last_sign_in', 'last_sign_in_time', 'last_sign_in_date',
    'lastlogin', 'last_active_date', 'last_active', 'last_active_at', 'last_seen', 'last_seen_at',
    'last_activity', 'last_activity_date', 'password_last_used',
  )
  const si = ix('status', 'user_account_status', 'account_status', 'user_status', 'state', 'account_state', 'employment', 'employment_status', 'active', 'is_active')
  const ai = ix('app', 'application', 'service', 'product')
  const xi = ix('external', 'is_external', 'guest', 'is_guest', 'is_guest_user', 'outside_collaborator', 'is_outside_collaborator')
  const accountEnabled = ix('account_enabled', 'is_enabled')
  const loginIx = ix('login', 'username', 'user_name')
  const adminFlag = ix('is_admin', 'admin', 'is_super_admin', 'super_admin', 'delegated_admin', 'is_delegated_admin')
  if (idi < 0) return []
  const format = detectExportFormat(rows[0])
  const source = opts.source ? `${format} · ${opts.source}` : format
  const importedAt = opts.importedAt || isoDay(opts.now || new Date())
  const byKey = new Map<string, Grant>()
  for (const c of rows.slice(1)) {
    let email = (c[idi] || '').trim().toLowerCase()
    let fromEmailCol = ei >= 0
    if ((!email || (ei >= 0 && !email.includes('@'))) && loginIx >= 0 && loginIx !== idi) {
      const login = (c[loginIx] || '').trim().toLowerCase() // e.g. Salesforce/GitLab username identity
      if (login) { email = login; fromEmailCol = false }
    }
    if (!email || /\s/.test(email)) continue
    if (fromEmailCol && !email.includes('@')) continue // bad email row, no login identity to fall back on
    const status = si >= 0 ? (c[si] || '').trim() : ''
    if (/^bot$/i.test(status)) continue
    let role = ((ri >= 0 && c[ri]) || '').trim()
    if (!role && /admin|owner|guest|member|maintainer/i.test(status)) role = status
    const flagVal = adminFlag >= 0 ? (c[adminFlag] || '').trim() : ''
    if (!role && adminFlag >= 0 && (parseBool(flagVal) === true || isAdminRole(flagVal)))
      role = /super/.test(h[adminFlag]) || /super/i.test(flagVal) ? 'Super Admin' : 'Admin'
    const grantApp = ((ai >= 0 && c[ai]) || app).trim() || app
    const enabled = accountEnabled >= 0 ? parseBool(c[accountEnabled] || '') : null
    const statusBool = si >= 0 && /^(true|false|yes|no|1|0)$/i.test(status) ? parseBool(status) : null
    const employment = /access (revoked|removed)|revoked/i.test(status)
      ? 'revoked'
      : /leaver|left|terminated|departed|offboarded|former|ex[- ]employee/i.test(status)
        ? 'leaver'
        : /deactivated|suspended|archived|blocked|disabled|deprovisioned|deleted|removed|inactive/i.test(status) ||
            enabled === false || statusBool === false
          ? 'deactivated'
          : /invited|pending|staged/i.test(status)
            ? 'invited'
            : statusBool === true || enabled === true ||
                /^(active|enabled|member|admin|owner|guest|licensed|basic|current)$/i.test(status) ||
                /admin|owner|guest|member|maintainer/i.test(status)
              ? 'active'
              : 'unknown' // no/unrecognised status: absence is not "active", nor a failure
    const name =
      (ni >= 0 ? (c[ni] || '').trim() : '') ||
      [fni >= 0 ? (c[fni] || '').trim() : '', lni >= 0 ? (c[lni] || '').trim() : ''].filter(Boolean).join(' ')
    const extRaw = xi >= 0 ? (c[xi] || '').trim() : ''
    const external: TriState =
      (/guest|external|outside/i.test(role) && format !== 'GitLab export') || /^(external|guest|outside)/i.test(extRaw)
      ? true
      : /^(internal|employee|member)/i.test(extRaw)
        ? false
        : xi >= 0
          ? parseBool(extRaw)
          : null
    const admin: TriState = role
      ? isAdminRole(role) || parseBool(flagVal) === true
      : adminFlag >= 0
        ? parseBool(flagVal)
        : null
    const grant: Grant = {
      id: `imp-${grantKey({ app: grantApp, email }).replace(/[^a-z0-9]+/g, '-')}`,
      app: grantApp,
      email,
      name,
      role,
      admin,
      mfa: mi >= 0 ? parseBool(c[mi] || '') : null,
      external,
      employment,
      lastLogin: li >= 0 ? normalizeDate(c[li] || '') : '',
      lastLoginKnown: li >= 0,
      review: 'pending',
      source,
      importedAt,
    }
    const prev = byKey.get(grantKey(grant))
    if (!prev || grant.lastLogin >= prev.lastLogin) byKey.set(grantKey(grant), grant)
  }
  return [...byKey.values()]
}

/**
 * Parse an HR leaver list (generic, BambooHR or Workday aliases): email /
 * Work Email / Email - Work, name / Worker / Legal Name / first+last,
 * termination date / last working day / separation date. A missing
 * termination column still means "these people left" — date stays unknown.
 */
export function parseLeaversCsv(text: string, opts: ImportOpts = {}): Leaver[] {
  const rows = splitCsv(text)
  if (rows.length < 2) return []
  const h = normHeaders(rows[0])
  const ix = aliasIx(h)
  const ei = ix('email', 'work_email', 'email_work', 'employee_email', 'primary_email', 'email_address', 'business_email', 'user_principal_name')
  const ni = ix('name', 'full_name', 'fullname', 'employee_name', 'legal_name', 'worker', 'display_name')
  const fni = ix('first_name', 'firstname')
  const lni = ix('last_name', 'lastname')
  const ti = ix(
    'termination_date', 'date_of_termination', 'terminated_on', 'termination', 'last_working_day', 'last_day',
    'separation_date', 'departure_date', 'employment_end_date', 'end_date', 'effective_date',
  )
  if (ei < 0 && ni < 0 && fni < 0) return []
  const format = detectExportFormat(rows[0])
  const source = opts.source ? `${format} · ${opts.source}` : format === 'CSV import' ? 'HR leaver list' : format
  const importedAt = opts.importedAt || isoDay(opts.now || new Date())
  const byKey = new Map<string, Leaver>()
  for (const c of rows.slice(1)) {
    const email = ei >= 0 ? (c[ei] || '').trim().toLowerCase() : ''
    const name =
      (ni >= 0 ? (c[ni] || '').trim() : '') ||
      [fni >= 0 ? (c[fni] || '').trim() : '', lni >= 0 ? (c[lni] || '').trim() : ''].filter(Boolean).join(' ')
    if (!email && !name) continue
    if (email && !email.includes('@')) continue
    const key = email || `name:${normName(name)}`
    const leaver: Leaver = {
      id: `leaver-${key.replace(/[^a-z0-9]+/g, '-')}`,
      email,
      name,
      terminationDate: ti >= 0 ? normalizeDate(c[ti] || '') : '',
      source,
      importedAt,
    }
    const prev = byKey.get(key)
    if (!prev || leaver.terminationDate >= prev.terminationDate) byKey.set(key, leaver)
  }
  return [...byKey.values()]
}

export function mergeLeavers(existing: Leaver[], incoming: Leaver[]): { leavers: Leaver[]; added: number; updated: number } {
  const key = (l: Leaver) => l.email.trim().toLowerCase() || `name:${normName(l.name)}`
  const byKey = new Map(existing.map((l) => [key(l), l]))
  let added = 0
  let updated = 0
  for (const l of incoming) {
    const prev = byKey.get(key(l))
    if (prev) {
      byKey.set(key(l), { ...l, id: prev.id, name: l.name || prev.name, email: l.email || prev.email, terminationDate: l.terminationDate || prev.terminationDate })
      updated++
    } else {
      byKey.set(key(l), l)
      added++
    }
  }
  return { leavers: [...byKey.values()], added, updated }
}

/**
 * Cross-match HR leavers to grants. Email is the primary match; an exact
 * full-name match (2+ tokens) is lower confidence and labelled as such.
 * A future termination date is an upcoming leaver, not flagged yet. A grant
 * already revoked/deactivated/invited keeps that primary status (annotated,
 * not upgraded to a leaver finding). Leavers with no grants are clean.
 */
export function applyLeavers(grants: Grant[], leavers: Leaver[], now = new Date()) {
  const today = isoDay(now)
  const due = leavers.filter((l) => !l.terminationDate || l.terminationDate <= today)
  const upcoming = leavers.filter((l) => l.terminationDate && l.terminationDate > today)
  const byEmail = new Map(due.filter((l) => l.email).map((l) => [l.email.trim().toLowerCase(), l]))
  const byName = new Map(
    due.filter((l) => normName(l.name).split(' ').filter(Boolean).length >= 2).map((l) => [normName(l.name), l]),
  )
  const matchedLeavers = new Set<string>()
  let matchedGrants = 0
  const out = grants.map((g) => {
    const emailHit = byEmail.get(g.email.trim().toLowerCase())
    const nameHit = !emailHit && normName(g.name).split(' ').filter(Boolean).length >= 2 ? byName.get(normName(g.name)) : undefined
    const hit = emailHit || nameHit
    if (!hit) return g
    matchedLeavers.add(hit.id)
    matchedGrants++
    const closed = ['revoked', 'deactivated', 'invited'].includes(g.employment)
    return {
      ...g,
      employment: closed ? g.employment : 'leaver',
      leaverMatch: (emailHit ? 'email' : 'name') as 'email' | 'name',
      terminationDate: hit.terminationDate || g.terminationDate || '',
    }
  })
  return {
    grants: out,
    matchedGrants,
    matchedLeavers: due.filter((l) => matchedLeavers.has(l.id)),
    unmatchedLeavers: due.filter((l) => !matchedLeavers.has(l.id)), // no grants = clean
    upcomingLeavers: upcoming,
  }
}

/**
 * Merge imported grants, deduped by app + identity (user + system).
 * - First real data auto-clears SAMPLE: if either side has real grants,
 *   sample grants never survive the merge (and sample never joins real data).
 * - Re-import refreshes known fields, keeps id + review decision + exception,
 *   and an unknown incoming field never erases earlier known evidence.
 */
export function mergeGrants(existing: Grant[], incoming: Grant[]): { grants: Grant[]; added: number; updated: number; sampleCleared: number } {
  const anyReal = [...existing, ...incoming].some((g) => !g.sample)
  const sampleCleared = anyReal ? existing.filter((g) => g.sample).length : 0
  const base = anyReal ? existing.filter((g) => !g.sample) : existing
  const inc = anyReal ? incoming.filter((g) => !g.sample) : incoming
  const byKey = new Map(base.map((g) => [grantKey(g), g]))
  let added = 0
  let updated = 0
  for (const g of inc) {
    const prev = byKey.get(grantKey(g))
    if (prev) {
      const employment = g.employment === 'unknown' ? prev.employment : g.employment
      byKey.set(grantKey(g), {
        ...g,
        id: prev.id,
        review: prev.review,
        name: g.name || prev.name,
        role: g.role || prev.role,
        admin: g.admin === null ? prev.admin : g.admin,
        mfa: g.mfa === null ? prev.mfa : g.mfa,
        external: g.external === null ? prev.external : g.external,
        employment,
        ...(g.lastLoginKnown === false && prev.lastLogin
          ? { lastLogin: prev.lastLogin, lastLoginKnown: true }
          : {}),
        exceptionReason: g.exceptionReason ?? prev.exceptionReason,
        exceptionUntil: g.exceptionUntil ?? prev.exceptionUntil,
        // A known non-leaver status on re-import clears a stale leaver match;
        // an unknown status keeps it.
        leaverMatch: employment === 'leaver' ? g.leaverMatch || prev.leaverMatch : '',
        terminationDate: employment === 'leaver' ? g.terminationDate || prev.terminationDate : '',
        source: g.source || prev.source,
        importedAt: g.importedAt || prev.importedAt,
        sample: prev.sample && g.sample ? true : undefined,
      })
      updated++
    } else {
      byKey.set(grantKey(g), g)
      added++
    }
  }
  return { grants: [...byKey.values()], added, updated, sampleCleared }
}

/** Edit-in-place. Editing app/email onto an existing grant merges into it
 *  (never a duplicate); the surviving grant keeps its id and review decision. */
export function updateGrant(
  grants: Grant[],
  id: string,
  patch: Partial<Grant>,
): { grants: Grant[]; ok: boolean; mergedInto?: string } {
  const target = grants.find((g) => g.id === id)
  if (!target) return { grants, ok: false }
  const edited: Grant = { ...target, ...patch, id: target.id, sample: patch.sample ?? target.sample }
  if (patch.role !== undefined && patch.admin === undefined)
    edited.admin = edited.role ? isAdminRole(edited.role) : null
  const clash = grants.find((g) => g.id !== id && grantKey(g) === grantKey(edited))
  if (!clash) return { grants: grants.map((g) => (g.id === id ? edited : g)), ok: true }
  const merged: Grant = { ...clash, ...edited, id: clash.id, review: clash.review, sample: clash.sample && edited.sample ? true : undefined }
  return { grants: grants.filter((g) => g.id !== id).map((g) => (g.id === clash.id ? merged : g)), ok: true, mergedInto: clash.id }
}

const cap = (v: unknown, n = 500) => String(v ?? '').slice(0, n)

/** Validate/coerce grants restored from a JSON backup or local storage.
 *  Missing tri-state fields restore as unknown (null), not false. */
export function sanitizeGrants(value: unknown): Grant[] | null {
  if (!Array.isArray(value)) return null
  const out: Grant[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const email = cap(r.email, 320).trim().toLowerCase()
    const app = cap(r.app, 120).trim()
    if (!email || !app) continue
    const role = cap(r.role, 200)
    const tri = (v: unknown): TriState => (typeof v === 'boolean' ? v : null)
    out.push({
      id: cap(r.id, 200) || `imp-${grantKey({ app, email }).replace(/[^a-z0-9]+/g, '-')}`,
      app,
      email,
      name: cap(r.name, 200),
      role,
      admin: tri(r.admin) ?? (role ? isAdminRole(role) : null),
      mfa: tri(r.mfa),
      external: tri(r.external) ?? (/guest|external/i.test(role) ? true : null),
      employment: ['leaver', 'deactivated', 'invited', 'revoked', 'active'].includes(String(r.employment))
        ? String(r.employment)
        : 'unknown',
      lastLogin: normalizeDate(cap(r.lastLogin, 60)) || (cap(r.lastLogin, 60).trim() && !parseDate(cap(r.lastLogin, 60)) ? cap(r.lastLogin, 60).trim() : ''),
      lastLoginKnown:
        r.lastLoginKnown === true ? true : r.lastLoginKnown === false ? false : cap(r.lastLogin, 60).trim() !== '',
      review: ['approved', 'revoke'].includes(String(r.review)) ? String(r.review) : 'pending',
      ...(r.sample === true ? { sample: true } : {}),
      ...(cap(r.source) ? { source: cap(r.source) } : {}),
      ...(normalizeDate(cap(r.importedAt, 60)) ? { importedAt: normalizeDate(cap(r.importedAt, 60)) } : {}),
      ...(cap(r.exceptionReason) ? { exceptionReason: cap(r.exceptionReason) } : {}),
      ...(cap(r.exceptionUntil, 60).trim() ? { exceptionUntil: normalizeDate(cap(r.exceptionUntil, 60)) || cap(r.exceptionUntil, 60).trim() } : {}),
      ...(r.leaverMatch === 'email' || r.leaverMatch === 'name' ? { leaverMatch: r.leaverMatch } : {}),
      ...(normalizeDate(cap(r.terminationDate, 60)) ? { terminationDate: normalizeDate(cap(r.terminationDate, 60)) } : {}),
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

export function sanitizeLeavers(value: unknown): Leaver[] {
  if (!Array.isArray(value)) return []
  const out: Leaver[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const email = cap(r.email, 320).trim().toLowerCase()
    const name = cap(r.name, 200).trim()
    if (!email && !name) continue
    out.push({
      id: cap(r.id, 200) || `leaver-${(email || normName(name)).replace(/[^a-z0-9]+/g, '-')}`,
      email,
      name,
      terminationDate: normalizeDate(cap(r.terminationDate, 60)),
      ...(cap(r.source) ? { source: cap(r.source) } : {}),
      ...(normalizeDate(cap(r.importedAt, 60)) ? { importedAt: normalizeDate(cap(r.importedAt, 60)) } : {}),
    })
  }
  return mergeLeavers([], out).leavers
}

export type BackupState = { grants: Grant[]; leavers: Leaver[]; reviewDueDate: string }

export function makeBackup(state: BackupState, now = new Date()) {
  return {
    app: 'AccessWarden',
    version: '0.3.0',
    exportedAt: now.toISOString(),
    dataClass: state.grants.some((g) => g.sample) ? 'SAMPLE' : 'REAL',
    grants: state.grants,
    leavers: state.leavers,
    reviewDueDate: state.reviewDueDate || '',
  }
}

/** Restore a v0.3 backup object OR a legacy plain grants array (round-trip). */
export function sanitizeBackup(value: unknown): BackupState | null {
  if (Array.isArray(value)) {
    const grants = sanitizeGrants(value)
    return grants ? { grants, leavers: [], reviewDueDate: '' } : null
  }
  if (!value || typeof value !== 'object') return null
  const r = value as Record<string, unknown>
  const grants = sanitizeGrants(r.grants)
  if (!grants) return null
  return {
    grants,
    leavers: sanitizeLeavers(r.leavers),
    reviewDueDate: normalizeDate(cap(r.reviewDueDate, 60)),
  }
}

/** Spreadsheet formula + unsafe-scheme guard for every exported cell. */
export const guard = (s: string) =>
  (/^\s*[=+\-@|]/.test(s) || /^[\t\r]/.test(s) || /^\s*(javascript|data|vbscript)\s*:/i.test(s) ? "'" + s : s)
const csvCell = (v: unknown) => {
  const s = guard(String(v ?? ''))
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
}
const triCell = (v: TriState) => (v === null ? 'unknown' : v)

/** Review checklist export. Sample rows are labelled SAMPLE, unknowns read
 *  "unknown" (never false), provenance + exception + leaver match included. */
export function reviewCsv(g: Grant[]): string {
  return [
    'data_class,app,email,name,role,admin,mfa,external,employment,last_login,last_login_known,review_decision,source,imported_at,exception_reason,exception_until,leaver_match,termination_date',
    ...g.map((x) =>
      [
        x.sample ? 'SAMPLE' : 'REAL', x.app, x.email, x.name, x.role || 'unknown', triCell(x.admin), triCell(x.mfa),
        triCell(x.external), x.employment, x.lastLogin, x.lastLoginKnown !== false, x.review,
        x.source || '', x.importedAt || '', x.exceptionReason || '', x.exceptionUntil || '',
        x.leaverMatch || '', x.terminationDate || '',
      ].map(csvCell).join(','),
    ),
  ].join('\n')
}

export function filterGrants(g: Grant[], query: string, app: string): Grant[] {
  const q = query.trim().toLowerCase()
  return g.filter(
    (x) =>
      (app === 'All apps' || x.app === app) &&
      (!q ||
        `${x.email} ${x.name} ${x.app} ${x.role} ${x.employment} ${x.source || ''}${x.admin === true ? ' admin' : x.admin === null ? ' admin-unknown' : ''}${x.external === true ? ' external guest' : x.external === null ? ' external-unknown' : ''}${x.mfa === true ? ' mfa' : x.mfa === false ? ' no-mfa no mfa' : ' mfa-unknown'}${x.sample ? ' sample' : ''}`
          .toLowerCase()
          .includes(q)),
  )
}

/** Remove an HR leaver and un-match grants it had flagged (back to unknown
 *  employment — removal is not proof they are active again). */
export function removeLeaver(grants: Grant[], leavers: Leaver[], leaverId: string) {
  const gone = leavers.find((l) => l.id === leaverId)
  const rest = leavers.filter((l) => l.id !== leaverId)
  if (!gone) return { grants, leavers: rest }
  const reapplied = applyLeavers(
    grants.map((g) =>
      g.leaverMatch && ((gone.email && g.email.toLowerCase() === gone.email.toLowerCase()) || normName(g.name) === normName(gone.name))
        ? { ...g, employment: g.employment === 'leaver' ? 'unknown' : g.employment, leaverMatch: '' as const, terminationDate: '' }
        : g,
    ),
    rest,
  )
  return { grants: reapplied.grants, leavers: rest }
}

/** Findings export: active + suppressed, SAMPLE labelled, cells guarded. */
export function findingsCsv(g: Grant[], now = new Date()): string {
  const { active, suppressed } = auditFindings(g, now)
  const row = (f: Finding, status: string) =>
    [f.sample ? 'SAMPLE' : 'REAL', status, f.severity, f.kind, f.detail, f.confidence || ''].map(csvCell).join(',')
  return [
    'data_class,status,severity,kind,detail,match_confidence',
    ...active.map((f) => row(f, 'active')),
    ...suppressed.map((f) => row(f, 'suppressed-accepted-risk')),
  ].join('\n')
}

export function sampleGrants(now = new Date()): Grant[] {
  const daysAgo = (n: number) => isoDay(new Date(now.getTime() - n * DAY))
  const rows: Array<[string, string, string, string, boolean, boolean, string, number]> = [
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
    source: 'Built-in SAMPLE',
    importedAt: isoDay(now),
  }))
}

export const sample: Grant[] = sampleGrants()
