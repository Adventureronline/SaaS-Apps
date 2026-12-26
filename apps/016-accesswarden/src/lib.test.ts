import { describe, it, expect } from 'vitest'
import {
  daysSince,
  filterGrants,
  findings,
  mergeGrants,
  normalizeDate,
  parseCsv,
  reviewCsv,
  sampleGrants,
  sanitizeGrants,
  splitCsv,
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
    expect(g![0].lastLogin).toBe('')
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
