import { describe, it, expect } from 'vitest'
import {
  applyLeavers,
  auditFindings,
  auditSummary,
  daysSince,
  detectExportFormat,
  exceptionState,
  filterGrants,
  findings,
  findingsCsv,
  guard,
  makeBackup,
  mergeGrants,
  mergeLeavers,
  normalizeDate,
  parseBool,
  parseCsv,
  parseLeaversCsv,
  removeLeaver,
  reviewCsv,
  reviewProgress,
  sampleGrants,
  sanitizeBackup,
  sanitizeGrants,
  splitCsv,
  unknownCounts,
  updateGrant,
} from './lib'

const now = new Date('2026-12-26T12:00:00Z')

describe('sample data', () => {
  it('has ~14 labelled grants across six apps with relative dates', () => {
    const s = sampleGrants(now)
    expect(s).toHaveLength(14)
    expect(s.every((g) => g.sample)).toBe(true)
    expect(new Set(s.map((g) => g.app))).toEqual(
      new Set(['Slack', 'GitHub', 'Google Workspace', 'Notion', 'AWS', 'Stripe']),
    )
    const leaver = s.find((g) => g.employment === 'leaver')!
    expect(daysSince(leaver.lastLogin, now)).toBe(140)
    // Same offsets a year later: the demo never goes stale.
    const later = sampleGrants(new Date('2027-12-26T12:00:00Z'))
    expect(daysSince(later.find((g) => g.employment === 'leaver')!.lastLogin, new Date('2027-12-26T12:00:00Z'))).toBe(140)
  })

  it('produces varied findings in severity order', () => {
    const f = findings(sampleGrants(now), now)
    const kinds = new Set(f.map((x) => x.kind))
    expect(kinds).toContain('Leaver still has access')
    expect(kinds).toContain('Admin without MFA')
    expect(kinds).toContain('Dormant 90d+')
    expect(kinds).toContain('External user')
    expect(kinds).toContain('Admin sprawl') // 4 Slack admins
    expect(kinds).toContain('No MFA')
    expect(f[0].severity).toBe('high')
    expect(f.some((x) => x.severity === 'low')).toBe(true)
  })
})

describe('dates', () => {
  it('handles invalid, overflow, future and DD/MM/YYYY dates', () => {
    expect(normalizeDate('not-a-date')).toBe('')
    expect(normalizeDate('2026-02-31')).toBe('')
    expect(normalizeDate('01/12/2026')).toBe('2026-12-01')
    expect(normalizeDate('2026-12-01T09:30:00Z')).toBe('2026-12-01')
    expect(daysSince('garbage', now)).toBe(9999)
    expect(daysSince('2027-06-01', now)).toBe(0) // future clamps, never negative
  })

  it('flags an invalid stored last-login instead of calling it dormant', () => {
    const g = [{ ...sampleGrants(now)[0], lastLogin: '32/13/2026' }]
    const f = findings(g, now)
    expect(f.some((x) => x.kind === 'Invalid last-login date')).toBe(true)
    expect(f.some((x) => x.kind === 'Dormant 90d+')).toBe(false)
  })
})

describe('CSV parsing', () => {
  it('parses users CSV', () => {
    const g = parseCsv('email,role,mfa,last_login,status\nx@c.com,admin,yes,2026-12-01,active\ny@c.com,member,no,2026-01-01,leaver', 'Slack')
    expect(g).toHaveLength(2)
    expect(g[0].admin && g[0].mfa).toBe(true)
    expect(g[1].employment).toBe('leaver')
  })

  it('handles quoted commas, escaped quotes, CRLF and BOM', () => {
    const csv = '\uFEFFemail,name,role,mfa,last_login,external\r\n"a@c.com","Rao, Arjun ""AJ""","Admin, Billing",yes,2026-12-20,yes\r\nb@c.com,"Multi\nLine",member,no,bogus-date,no\r\n'
    const g = parseCsv(csv, 'Stripe')
    expect(g).toHaveLength(2)
    expect(g[0].name).toBe('Rao, Arjun "AJ"')
    expect(g[0].role).toBe('Admin, Billing')
    expect(g[0].admin && g[0].external).toBe(true)
    expect(g[1].name).toBe('Multi\nLine')
    expect(g[1].lastLogin).toBe('') // invalid date normalised away
    expect(splitCsv('a,"b,c",d')).toEqual([['a', 'b,c', 'd']])
  })

  it('dedupes duplicate rows inside one file (last wins) and skips bad emails', () => {
    const g = parseCsv('email,role\nx@c.com,member\nX@c.com,admin\nnot-an-email,member\n,member', 'Slack')
    expect(g).toHaveLength(1)
    expect(g[0].role).toBe('admin')
  })

  it('returns [] without an email column', () => {
    expect(parseCsv('name,role\nA,admin', 'Slack')).toEqual([])
  })
})

describe('merge / review persistence', () => {
  it('re-import updates in place and keeps the review decision', () => {
    const first = parseCsv('email,role,mfa,last_login\nx@c.com,member,no,2026-01-01', 'Slack')
    const reviewed = [{ ...first[0], review: 'revoke' }]
    const second = parseCsv('email,role,mfa,last_login\nx@c.com,admin,yes,2026-12-25\ny@c.com,member,yes,2026-12-25', 'Slack')
    const { grants, added, updated } = mergeGrants(reviewed, second)
    expect(added).toBe(1)
    expect(updated).toBe(1)
    expect(grants).toHaveLength(2)
    const x = grants.find((g) => g.email === 'x@c.com')!
    expect(x.role).toBe('admin')
    expect(x.mfa).toBe(true)
    expect(x.review).toBe('revoke') // decision survives re-import
    expect(x.id).toBe(first[0].id)
  })

  it('same email in different apps is not a duplicate', () => {
    const a = parseCsv('email\nx@c.com', 'Slack')
    const b = parseCsv('email\nx@c.com', 'GitHub')
    expect(mergeGrants(a, b).grants).toHaveLength(2)
  })

  it('sanitizeGrants validates backups and keeps blank blank', () => {
    expect(sanitizeGrants([])).toEqual([])
    expect(sanitizeGrants('nope')).toBeNull()
    const g = sanitizeGrants([{ app: 'Slack', email: 'X@C.com', review: 'approved', lastLogin: 'junk' }, { app: '', email: 'y@c.com' }, null])
    expect(g).toHaveLength(1)
    expect(g![0].email).toBe('x@c.com')
    expect(g![0].review).toBe('approved')
    expect(g![0].lastLogin).toBe('junk') // retained so findings can flag it invalid
  })
})

describe('export & filter', () => {
  it('review csv guards formulas and quotes commas', () => {
    const csv = reviewCsv([{ ...sampleGrants(now)[0], email: '=evil', name: 'Rao, Arjun' }])
    expect(csv).toContain("'=evil")
    expect(csv).toContain('"Rao, Arjun"')
  })

  it('filterGrants searches and filters by app', () => {
    const s = sampleGrants(now)
    expect(filterGrants(s, 'priya', 'All apps')).toHaveLength(1)
    expect(filterGrants(s, '', 'AWS')).toHaveLength(2)
    expect(filterGrants(s, 'agency', 'GitHub')).toHaveLength(1)
    expect(filterGrants(s, 'agency', 'Slack')).toHaveLength(0)
  })

  it('admin sprawl >3', () => {
    const g = Array.from({ length: 4 }, (_, i) => ({ ...sampleGrants(now)[0], id: 'a' + i, email: `a${i}@c.com` }))
    expect(findings(g, now).some((x) => x.kind === 'Admin sprawl')).toBe(true)
  })
})

describe('real admin-console export formats', () => {
  it('Slack member list: status is the role, has-2fa, guests external, bots skipped, no dormancy false positives', () => {
    const csv = [
      'username,email,status,billing-active,has-2fa,has-sso,userid,fullname,displayname,expiration-timestamp',
      'priya,priya@acme.com,Workspace Admin,1,1,0,U1,Priya Nair,priya,',
      'agency,dev@agency.io,Workspace Owner,1,0,0,U2,Agency Dev,dev,',
      'guest,guest@partner.com,Multi-Channel Guest,1,1,0,U3,Partner Guest,guest,2027-01-01',
      'old,old@acme.com,Deactivated,0,0,0,U4,Old Timer,old,',
      'slackbot,,Bot,0,0,0,U5,Slackbot,slackbot,',
    ].join('\n')
    const g = parseCsv(csv, 'Slack')
    expect(g).toHaveLength(4) // bot row skipped
    const by = Object.fromEntries(g.map((x) => [x.email, x]))
    expect(by['priya@acme.com']).toMatchObject({ role: 'Workspace Admin', admin: true, mfa: true, name: 'Priya Nair', lastLoginKnown: false })
    expect(by['dev@agency.io']).toMatchObject({ admin: true, mfa: false })
    expect(by['guest@partner.com'].external).toBe(true)
    expect(by['old@acme.com'].employment).toBe('deactivated')
    const f = findings(g, now)
    expect(f.some((x) => x.kind === 'Admin without MFA')).toBe(true)
    expect(f.some((x) => x.kind === 'Dormant 90d+')).toBe(false) // export has no last-login column
    expect(f.filter((x) => x.detail.includes('old@acme.com'))).toHaveLength(1) // only the deactivated note
  })

  it('Slack analytics: one row per day dedupes to latest last_active_date', () => {
    const csv = [
      'date,user_id,email_address,display_name,account_type,is_billable_seat,last_active_date',
      '2026-12-01,U1,a@acme.com,A,Member,1,2026-12-01',
      '2026-12-02,U1,a@acme.com,A,Member,1,2026-12-24',
      '2026-12-03,U1,a@acme.com,A,Member,1,2026-12-10',
    ].join('\n')
    const g = parseCsv(csv, 'Slack')
    expect(g).toHaveLength(1)
    expect(g[0].lastLogin).toBe('2026-12-24')
  })

  it('Google Workspace download: Email Address, Last sign-in, 2-Step Verification, Suspended, Never signed in', () => {
    const csv = [
      'First Name,Last Name,Email Address,Status,Last sign-in,2-Step Verification enrollment,Recovery Email',
      'Priya,Nair,priya@acme.com,Active,"Dec 24, 2026, 9:15 AM",True,priya.personal@gmail.com',
      'Rahul,Verma,rahul@acme.com,Suspended,"Aug 10, 2026, 10:00 AM",False,',
      'New,Joiner,new@acme.com,Active,Never signed in,False,',
      'Ops,Team,ops@acme.com,Active,2026-09-01,Not enrolled,',
    ].join('\n')
    const g = parseCsv(csv, 'Google Workspace')
    expect(g).toHaveLength(4)
    const by = Object.fromEntries(g.map((x) => [x.email, x]))
    expect(by['priya@acme.com']).toMatchObject({ name: 'Priya Nair', mfa: true, lastLogin: '2026-12-24' })
    expect(by['rahul@acme.com'].employment).toBe('deactivated')
    expect(by['new@acme.com'].lastLogin).toBe('')
    expect(by['ops@acme.com'].mfa).toBe(false)
    const f = findings(g, now)
    expect(f.some((x) => x.detail.includes('new@acme.com') && x.kind === 'Dormant 90d+')).toBe(true) // never signed in
    expect(f.some((x) => x.detail.includes('ops@acme.com') && x.kind === 'Dormant 90d+')).toBe(true) // Sep -> Dec
    expect(f.filter((x) => x.detail.includes('rahul@acme.com'))).toHaveLength(1)
  })

  it('GitHub org membership report: login identity, owner role, 2fa_enabled, no email/last-login needed', () => {
    const csv = [
      'login,name,role,public,2fa_enabled',
      'priya-dev,Priya Nair,owner,true,true',
      'agency-dev,Agency Dev,owner,false,false',
      'tom-b,Tom Becker,member,true,true',
    ].join('\n')
    const g = parseCsv(csv, 'GitHub')
    expect(g).toHaveLength(3)
    expect(g[0]).toMatchObject({ email: 'priya-dev', admin: true, mfa: true, lastLoginKnown: false })
    const f = findings(g, now)
    expect(f).toHaveLength(1)
    expect(f[0].kind).toBe('Admin without MFA')
  })

  it('AWS IAM credential report: user identity, mfa_active, password_last_used no_information', () => {
    const csv = [
      'user,arn,user_creation_time,password_enabled,password_last_used,mfa_active',
      'cloud-admin,arn:aws:iam::123:user/cloud-admin,2025-01-01,true,2026-12-25T10:00:00Z,false',
      'old-contractor,arn:aws:iam::123:user/old,2024-01-01,true,no_information,true',
      '<root_account>,arn:aws:iam::123:root,2020-01-01,true,2026-12-01T10:00:00Z,true',
    ].join('\n')
    const g = parseCsv(csv, 'AWS')
    expect(g).toHaveLength(3)
    expect(g[0]).toMatchObject({ email: 'cloud-admin', mfa: false, lastLogin: '2026-12-25' })
    expect(g[1].lastLogin).toBe('')
    expect(findings(g, now).some((x) => x.detail.includes('old-contractor') && x.kind === 'Dormant 90d+')).toBe(true)
  })

  it('semicolon-delimited European Excel export', () => {
    const g = parseCsv('email;role;mfa;last_login\na@acme.com;admin;yes;2026-12-20', 'Notion')
    expect(g).toHaveLength(1)
    expect(g[0]).toMatchObject({ admin: true, mfa: true, lastLogin: '2026-12-20' })
  })
})

describe('audit edge cases (2026-12-26 deep audit)', () => {
  it('US MM/DD/YYYY, epoch and month-name dates; dormant boundary 90 vs 91', () => {
    expect(normalizeDate('12/24/2026')).toBe('2026-12-24')
    expect(normalizeDate('24/12/2026')).toBe('2026-12-24')
    expect(normalizeDate('01/12/2026')).toBe('2026-12-01') // ambiguous stays DD/MM
    expect(normalizeDate('1766534400')).toBe('2025-12-24')
    expect(normalizeDate('December 24, 2026')).toBe('2026-12-24')
    expect(normalizeDate('24 Dec 2026')).toBe('2026-12-24')
    const base = sampleGrants(now)[0]
    expect(findings([{ ...base, lastLogin: '2026-09-27' }], now).some((x) => x.kind === 'Dormant 90d+')).toBe(false) // exactly 90d
    expect(findings([{ ...base, lastLogin: '2026-09-26' }], now).some((x) => x.kind === 'Dormant 90d+')).toBe(true) // 91d
    expect(findings([{ ...base, lastLogin: '2027-06-01' }], now).some((x) => x.kind === 'Future last-login date')).toBe(true)
  })

  it('Microsoft 365 and Okta exports', () => {
    const m365 = parseCsv(
      'User principal name,Display name,Account enabled,Last sign-in,MFA status\nalice@acme.com,Alice A,false,2026-01-01,Registered\nbob@acme.com,Bob B,true,2026-12-20,Not registered',
      'Microsoft 365',
    )
    expect(m365).toHaveLength(2)
    expect(m365[0]).toMatchObject({ email: 'alice@acme.com', name: 'Alice A', employment: 'deactivated', mfa: true })
    expect(m365[1].mfa).toBe(false)
    const okta = parseCsv(
      'login,email,firstName,lastName,status,lastLogin\na,a@acme.com,Alice,Smith,DEPROVISIONED,2026-01-01\nb,b@acme.com,Bob,Jones,STAGED,\nc,c@acme.com,Cat,Lee,ACTIVE,2026-12-25',
      'Okta',
    )
    expect(okta.map((g) => g.employment)).toEqual(['deactivated', 'invited', 'active'])
    expect(okta[0].name).toBe('Alice Smith')
    // Invited/deactivated get one low note, no MFA/dormant/external pile-up.
    const f = findings(okta, now)
    expect(f.filter((x) => x.detail.includes('b@acme.com'))).toHaveLength(1)
    expect(f.some((x) => x.kind === 'Pending invite')).toBe(true)
  })

  it('word-valued flags, non-admin role, deleted/former statuses, outside collaborator', () => {
    const g = parseCsv(
      'email,role,external,mfa\na@x.com,Member (non-admin),External,Enabled (SMS)\nb@x.com,member,Internal,Not enabled',
      'Notion',
    )
    expect(g[0]).toMatchObject({ admin: false, external: true, mfa: true })
    expect(g[1]).toMatchObject({ external: false, mfa: false })
    expect(parseCsv('email,is_admin,mfa\na@x.com,Admin,no', 'X')[0].admin).toBe(true)
    expect(parseCsv('email,status\na@x.com,Deleted', 'X')[0].employment).toBe('deactivated')
    expect(parseCsv('email,employment\na@x.com,Former employee', 'X')[0].employment).toBe('leaver')
    expect(parseCsv('login,role,2fa_enabled,outside_collaborator\nagency,member,true,true', 'GitHub')[0].external).toBe(true)
  })

  it('deactivated admins do not count toward sprawl or external findings', () => {
    const g = Array.from({ length: 4 }, (_, i) => ({
      ...sampleGrants(now)[0], id: 'd' + i, email: `d${i}@c.com`, employment: 'deactivated', external: true,
    }))
    const f = findings(g, now)
    expect(f).toHaveLength(4)
    expect(f.every((x) => x.kind === 'Deactivated/suspended account')).toBe(true)
  })

  it('formula guard covers leading space/tab/pipe; re-import without last-login keeps dormancy evidence', () => {
    const csv = reviewCsv([{ ...sampleGrants(now)[0], name: '  =2+2', role: '\t@SUM(A1)', email: '|evil' }])
    expect(csv).toContain("'  =2+2")
    expect(csv).toContain("'\t@SUM(A1)")
    expect(csv).toContain("'|evil")
    const rich = parseCsv('email,role,mfa,last_login\nx@c.com,admin,yes,2026-01-01', 'Slack')
    const poor = parseCsv('email,status,has-2fa\nx@c.com,Workspace Admin,1', 'Slack')
    const { grants } = mergeGrants(rich, poor)
    expect(grants[0].lastLogin).toBe('2026-01-01')
    expect(grants[0].lastLoginKnown).toBe(true)
  })

  it('sanitizeGrants makes duplicate ids unique', () => {
    const g = sanitizeGrants([
      { id: 'same', app: 'Slack', email: 'a@c.com' },
      { id: 'same', app: 'GitHub', email: 'a@c.com' },
    ])!
    expect(new Set(g.map((x) => x.id)).size).toBe(2)
  })
})

describe('advance pass v0.3.0 — unknown is never a false finding', () => {
  it('CRITICAL: export with no MFA column = MFA unknown, zero No-MFA findings', () => {
    const g = parseCsv('email,name,role,last_login\na@x.com,Alice,Admin,2026-12-20\nb@x.com,Bob,Member,2026-12-20', 'Zoom', { source: 'users.csv', now })
    expect(g.every((x) => x.mfa === null)).toBe(true)
    const f = findings(g, now)
    expect(f.some((x) => /MFA/.test(x.kind))).toBe(false)
    expect(unknownCounts(g, now).mfa).toBe(2)
    expect(g[0].source).toContain('users.csv') // provenance
    expect(g[0].importedAt).toBe('2026-12-26')
    expect(reviewCsv(g)).toContain(',unknown,') // exports unknown, never false
    expect(reviewCsv(g)).toContain(',true,unknown,unknown,') // admin,mfa,external
    expect(reviewCsv(g)).toContain(',false,unknown,unknown,')
  })

  it('blank/unrecognised MFA cell unknown; explicit no is a finding; inverse yes is not', () => {
    const g = parseCsv('email,mfa\na@x.com,\nb@x.com,maybe\nc@x.com,no\nd@x.com,yes', 'X')
    expect(g.map((x) => x.mfa)).toEqual([null, null, false, true])
    expect(findings(g, now).filter((x) => x.kind === 'No MFA')).toHaveLength(1)
    expect(parseBool('MFA not enabled')).toBe(false)
    expect(parseBool('Not registered')).toBe(false)
    expect(parseBool('n/a')).toBeNull()
  })

  it('missing role/status/external columns = unknown, counted separately', () => {
    const g = parseCsv('email\na@x.com', 'X')
    expect(g[0]).toMatchObject({ admin: null, external: null, employment: 'unknown', lastLoginKnown: false })
    expect(findings(g, now)).toEqual([]) // nothing known, nothing flagged
    const u = unknownCounts(g, now)
    expect(u).toMatchObject({ mfa: 1, admin: 1, external: 1, employment: 1, lastLogin: 1, grantsWithUnknown: 1 })
  })

  it('revoked access gets no findings (inverse), even admin/no-MFA/external/dormant', () => {
    const g = parseCsv('email,role,mfa,external,last_login,status\na@x.com,Admin,no,yes,2020-01-01,Access revoked', 'X')
    expect(g[0].employment).toBe('revoked')
    expect(findings(g, now)).toEqual([])
  })
})

describe('advance pass — sample purge and separate counts', () => {
  it('first real import auto-clears SAMPLE; sample never joins real data', () => {
    const real = parseCsv('email,mfa\na@x.com,yes', 'Slack')
    const merged = mergeGrants(sampleGrants(now), real)
    expect(merged.sampleCleared).toBe(14)
    expect(merged.grants.every((g) => !g.sample)).toBe(true)
    const again = mergeGrants(merged.grants, sampleGrants(now))
    expect(again.grants.every((g) => !g.sample)).toBe(true)
  })

  it('summary keeps real and sample counts apart; exports label SAMPLE', () => {
    const mixed = [...sampleGrants(now), ...parseCsv('email,mfa\na@x.com,no', 'Slack')]
    const s = auditSummary(mixed, now)
    expect(s.realGrants).toBe(1)
    expect(s.sampleGrants).toBe(14)
    expect(s.realFindings.total).toBe(1) // only the real No MFA
    expect(s.sampleFindings.total).toBeGreaterThan(1)
    expect(reviewCsv(mixed)).toContain('SAMPLE,Slack')
    expect(reviewCsv(mixed)).toContain('REAL,Slack,a@x.com')
    expect(findingsCsv(mixed, now)).toContain('SAMPLE,active')
  })
})

describe('advance pass — HR leaver cross-match', () => {
  const grants = () =>
    parseCsv(
      'email,name,role,mfa,external,last_login\ngone@x.com,Gone Person,Admin,no,yes,2020-01-01\nstay@x.com,Stay Person,Member,yes,no,2026-12-20\nnamed@x.com,Name Only,Admin,no,yes,2020-01-01',
      'Slack',
    )

  it('BambooHR aliases: email match primary, one finding only, excluded from sprawl', () => {
    const leavers = parseLeaversCsv('First Name,Last Name,Work Email,Termination Date\nGone,Person,gone@x.com,2026-11-01', { source: 'hr.csv', now })
    expect(leavers[0]).toMatchObject({ email: 'gone@x.com', name: 'Gone Person', terminationDate: '2026-11-01' })
    expect(leavers[0].source).toContain('BambooHR')
    const { grants: out, matchedGrants, unmatchedLeavers } = applyLeavers(grants(), leavers, now)
    expect(matchedGrants).toBe(1)
    expect(unmatchedLeavers).toHaveLength(0)
    const f = findings(out, now).filter((x) => x.detail.includes('gone@x.com'))
    expect(f).toHaveLength(1) // no duplicate MFA/dormant/external for a leaver
    expect(f[0]).toMatchObject({ kind: 'Leaver still has access', severity: 'high', confidence: 'email' })
    expect(f[0].detail).toContain('2026-11-01')
  })

  it('Workday aliases + name-only match is lower confidence and labelled', () => {
    const leavers = parseLeaversCsv('Worker,Email - Work,Termination Date\nName Only,,2026-10-01\nNobody Here,nobody@x.com,2026-10-01\nFuture Person,future@x.com,2027-06-01', { now })
    expect(leavers[0].source).toContain('Workday')
    const r = applyLeavers(grants(), leavers, now)
    const named = r.grants.find((g) => g.email === 'named@x.com')!
    expect(named).toMatchObject({ employment: 'leaver', leaverMatch: 'name' })
    const f = findings(r.grants, now).filter((x) => x.detail.includes('named@x.com'))
    expect(f).toHaveLength(1)
    expect(f[0].severity).toBe('medium')
    expect(f[0].detail).toContain('matched by name only — lower confidence')
    expect(r.unmatchedLeavers.map((l) => l.email)).toEqual(['nobody@x.com']) // no grants = clean
    expect(r.upcomingLeavers.map((l) => l.email)).toEqual(['future@x.com']) // not flagged yet
  })

  it('leaver admins do not inflate admin sprawl; revoked leaver stays clean', () => {
    const four = Array.from({ length: 4 }, (_, i) => ({
      ...sampleGrants(now)[0], id: 'l' + i, email: `l${i}@x.com`, sample: undefined,
    }))
    const leavers = parseLeaversCsv('email,termination_date\nl0@x.com,2026-01-01')
    const out = applyLeavers(four, leavers, now).grants
    expect(findings(out, now).some((x) => x.kind === 'Admin sprawl')).toBe(false) // 3 live admins
    const revoked = [{ ...four[0], employment: 'revoked' }]
    expect(findings(applyLeavers(revoked, leavers, now).grants, now)).toEqual([])
  })

  it('re-import dedupes leavers; removing a leaver un-flags to unknown', () => {
    const a = parseLeaversCsv('email,name,termination_date\ngone@x.com,Gone Person,2026-11-01')
    const merged = mergeLeavers(a, a)
    expect(merged.leavers).toHaveLength(1)
    expect(merged.updated).toBe(1)
    const matched = applyLeavers(grants(), a, now).grants
    const removed = removeLeaver(matched, a, a[0].id)
    expect(removed.leavers).toEqual([])
    expect(removed.grants.find((g) => g.email === 'gone@x.com')!.employment).toBe('unknown')
  })

  it('re-import with known active status clears a stale leaver match (inverse)', () => {
    const leavers = parseLeaversCsv('email,termination_date\ngone@x.com,2026-11-01')
    const matched = applyLeavers(grants(), leavers, now).grants
    const fresh = parseCsv('email,status,mfa\ngone@x.com,Active,yes', 'Slack')
    const out = mergeGrants(matched, fresh).grants.find((g) => g.email === 'gone@x.com')!
    expect(out.employment).toBe('active')
    expect(out.leaverMatch).toBe('')
  })
})

describe('advance pass — GitLab/Atlassian/Salesforce/Zoom recognition', () => {
  it('GitLab access levels; Guest role is not proof of external; MFA unknown', () => {
    const csv = 'Username,Name,Email,Access level\nalice,Alice A,alice@x.com,Owner\nbob,Bob B,bob@x.com,Maintainer\ncarol,Carol C,carol@x.com,Guest\ndave,Dave D,dave@x.com,Developer'
    expect(detectExportFormat(csv.split('\n')[0].split(','))).toBe('GitLab export')
    const g = parseCsv(csv, 'GitLab', { now })
    expect(g.map((x) => x.admin)).toEqual([true, true, false, false])
    expect(g[2].external).toBeNull()
    expect(g.every((x) => x.mfa === null && x.source === 'GitLab export')).toBe(true)
    expect(findings(g, now).some((x) => /MFA/.test(x.kind))).toBe(false)
  })

  it('Atlassian groups/product access + last seen', () => {
    const csv = 'Email address,Display name,Groups,Product access,Last seen\nadmin@x.com,Admin A,jira-admins,Jira,2026-12-20\nold@x.com,Old O,users,Jira,2026-01-01'
    const g = parseCsv(csv, 'Atlassian', { now })
    expect(g[0].source).toContain('Atlassian')
    expect(g[1].lastLogin).toBe('2026-01-01')
    expect(findings(g, now).some((x) => x.kind === 'Dormant 90d+' && x.detail.includes('old@x.com'))).toBe(true)
  })

  it('Salesforce Profile/Active/Last Login Date; inactive is deactivated', () => {
    const csv = 'Username,Name,Profile,User License,Active,Last Login Date\nadmin@x.com,Admin A,System Administrator,Salesforce,true,2026-12-20\ngone@x.com,Gone G,Standard User,Salesforce,false,2026-01-01\n,No Email,Standard User,Salesforce,true,2026-12-20'
    const g = parseCsv(csv, 'Salesforce', { now })
    expect(g).toHaveLength(2) // username identity used; blank identity skipped
    expect(g[0]).toMatchObject({ admin: true, employment: 'active', mfa: null })
    expect(g[0].source).toContain('Salesforce')
    expect(g[1].employment).toBe('deactivated')
    expect(findings(g, now).filter((x) => x.detail.includes('gone@x.com'))).toHaveLength(1)
  })

  it('Zoom Role/User Type/Last Login Time; no MFA column = unknown', () => {
    const csv = 'Email,First Name,Last Name,Role,User Type,Last Login Time\nowner@x.com,Olive,Owner,Owner,Licensed,2026-12-20\nidle@x.com,Ida,Idle,Member,Basic,2026-01-01'
    const g = parseCsv(csv, 'Zoom', { now })
    expect(g[0]).toMatchObject({ admin: true, name: 'Olive Owner', mfa: null })
    expect(g[0].source).toContain('Zoom')
    const f = findings(g, now)
    expect(f.some((x) => /MFA/.test(x.kind))).toBe(false)
    expect(f.some((x) => x.kind === 'Dormant 90d+' && x.detail.includes('idle@x.com'))).toBe(true)
  })
})

describe('advance pass — exceptions, review progress, edit, backup, hostile', () => {
  const risky = () => parseCsv('email,role,mfa,last_login,status\nbreak@x.com,Admin,no,2026-12-20,active', 'AWS')[0]

  it('accepted-risk suppresses until expiry, reappears after, listed separate', () => {
    const g = { ...risky(), exceptionReason: 'break-glass', exceptionUntil: '2027-01-31' }
    expect(exceptionState(g, now)).toBe('active')
    const during = auditFindings([g], now)
    expect(during.active).toEqual([])
    expect(during.suppressed).toHaveLength(1)
    expect(during.suppressed[0].detail).toContain('accepted risk until 2027-01-31')
    const after = auditFindings([g], new Date('2027-02-01T12:00:00Z'))
    expect(after.suppressed).toEqual([])
    expect(after.active[0].detail).toContain('exception expired')
    // Inverse/hostile: invalid expiry never suppresses.
    const bad = { ...risky(), exceptionReason: 'x', exceptionUntil: 'whenever' }
    expect(exceptionState(bad, now)).toBe('invalid')
    expect(auditFindings([bad], now).active).toHaveLength(1)
    expect(unknownCounts([bad], now).exceptionInvalid).toBe(1)
  })

  it('review due date + completion %; empty is unknown, not 0%', () => {
    const g = [risky(), { ...risky(), id: 'b', email: 'b@x.com', review: 'approved' }]
    expect(reviewProgress(g, '2026-12-31', now)).toMatchObject({ reviewed: 1, total: 2, pct: 50, status: 'upcoming', daysLeft: 5 })
    expect(reviewProgress(g, '2026-12-20', now).status).toBe('overdue')
    expect(reviewProgress([], '2026-12-31', now).pct).toBeNull()
    expect(reviewProgress(g, '', now).status).toBe('unknown')
  })

  it('edit-in-place: role re-derives admin; editing onto a duplicate merges', () => {
    const g = parseCsv('email,role,mfa\na@x.com,Member,yes\nb@x.com,Member,yes', 'Slack')
    const edited = updateGrant(g, g[0].id, { role: 'Admin' })
    expect(edited.grants[0].admin).toBe(true)
    const clash = updateGrant(g, g[0].id, { email: 'b@x.com' })
    expect(clash.grants).toHaveLength(1)
    expect(clash.mergedInto).toBe(g[1].id)
    expect(updateGrant(g, 'missing', { role: 'Admin' }).ok).toBe(false)
  })

  it('backup round-trip: grants, leavers, due date, exceptions, unknowns survive', () => {
    const state = {
      grants: [{ ...risky(), mfa: null, exceptionReason: 'break-glass', exceptionUntil: '2027-01-31', source: 'AWS IAM credential report · iam.csv', importedAt: '2026-12-26' }],
      leavers: parseLeaversCsv('email,name,termination_date\ngone@x.com,Gone Person,2026-11-01'),
      reviewDueDate: '2027-01-15',
    }
    const backup = makeBackup(state, now)
    expect(backup.version).toBe('0.3.0')
    expect(backup.dataClass).toBe('REAL')
    const restored = sanitizeBackup(JSON.parse(JSON.stringify(backup)))!
    expect(restored.grants[0]).toMatchObject({ mfa: null, exceptionUntil: '2027-01-31', source: state.grants[0].source })
    expect(restored.leavers).toHaveLength(1)
    expect(restored.reviewDueDate).toBe('2027-01-15')
    // Legacy plain-array backup still restores; junk does not.
    expect(sanitizeBackup([{ app: 'Slack', email: 'a@x.com' }])!.grants).toHaveLength(1)
    expect(sanitizeBackup({ nope: true })).toBeNull()
    expect(makeBackup({ grants: sampleGrants(now), leavers: [], reviewDueDate: '' }, now).dataClass).toBe('SAMPLE')
  })

  it('hostile cells: formula + unsafe-scheme guard on every export', () => {
    for (const evil of ['=2+2', '+2+2', '-2+2', '@SUM(A1)', '  =HYPERLINK("x")', '|calc', 'javascript:alert(1)', 'data:text/html,x', 'vbscript:x'])
      expect(guard(evil).startsWith("'")).toBe(true)
    const g = [{ ...risky(), name: '=cmd', source: 'javascript:alert(1)', exceptionReason: '@SUM(A1)' }]
    const csv = reviewCsv(g)
    expect(csv).toContain("'=cmd")
    expect(csv).toContain("'javascript:alert(1)")
    expect(csv).toContain("'@SUM(A1)")
    expect(findingsCsv([{ ...risky(), email: '=evil@x.com' }], now)).toContain("'=evil@x.com")
  })

  it('re-import dedupe user+system keeps exception/review; unknown never erases known', () => {
    const first = { ...risky(), review: 'approved', exceptionReason: 'break-glass', exceptionUntil: '2027-01-31' }
    const poor = parseCsv('email\na@x.com', 'AWS') // wait: different identity, replaced below
    expect(poor).toHaveLength(1)
    const reimport = parseCsv('email\nbreak@x.com', 'AWS') // no mfa/role/status columns
    const out = mergeGrants([first], reimport)
    expect(out.grants).toHaveLength(1)
    expect(out.grants[0]).toMatchObject({ review: 'approved', mfa: false, admin: true, exceptionUntil: '2027-01-31' })
    const otherApp = mergeGrants(out.grants, parseCsv('email\nbreak@x.com', 'Slack'))
    expect(otherApp.grants).toHaveLength(2) // same user, different system = separate grant
  })
})
