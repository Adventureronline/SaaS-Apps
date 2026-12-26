export type Answer={id:string;topic:string;question:string;answer:string;evidence:string;owner:string;approvedBy:string;approvedAt:string;expiresAt:string;keywords:string;sample?:boolean}
export type Q={id:string;text:string;section:string;status:'unanswered'|'matched'|'approved'|'gap';answerId?:string;confidence:number;reviewer?:string}
const STOP=new Set('do you your the a an is are have has how what when where which who with for and or to of in on at by we our us it this that be been can could please describe provide list state'.split(' '))
export const tokens=(s:string)=>[...new Set(s.toLowerCase().replace(/[^a-z0-9 ]/g,' ').split(/\s+/).filter(w=>w.length>2&&!STOP.has(w)))]
export function match(q:string,bank:Answer[],today=new Date().toISOString().slice(0,10)){
 const qt=tokens(q);let best:{a:Answer;score:number}|null=null
 for(const a of bank){ if(a.expiresAt&&a.expiresAt<today)continue
  const kw=tokens(a.keywords+' '+a.topic+' '+a.question)
  const hit=qt.filter(t=>kw.includes(t)||kw.some(k=>t.length>4&&k.startsWith(t.slice(0,5)))).length
  const score=qt.length?Math.round(hit/qt.length*100):0
  if(!best||score>best.score)best={a,score}}
 return best&&best.score>=25?best:null}
export const stale=(a:Answer,today=new Date().toISOString().slice(0,10))=>!!a.expiresAt&&a.expiresAt<today
export const expiringSoon=(a:Answer,days=30)=>{if(!a.expiresAt)return false;const d=(+new Date(a.expiresAt)-+new Date())/864e5;return d>=0&&d<=days}
export function parseQuestions(text:string):Q[]{return text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).filter(l=>!/^section,question/i.test(l)).map((l,i)=>{
 const parts=l.split(',');const hasSec=parts.length>1&&parts[0].length<40&&!parts[0].includes('?')
 return{id:'q'+Date.now()+'-'+i,text:(hasSec?parts.slice(1).join(','):l).trim().replace(/^"|"$/g,''),section:hasSec?parts[0].trim():'General',status:'unanswered' as const,confidence:0}})}
export const csvCell=(s:string)=>{let v=String(s??'');if(/^[=+\-@]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'}
export function exportCsv(qs:Q[],bank:Answer[]){const rows=[['Section','Question','Answer','Evidence','Confidence %','Status','Approved by','Answer expires']]
 for(const q of qs){const a=bank.find(x=>x.id===q.answerId);rows.push([q.section,q.text,q.status==='gap'?'':a?.answer||'',a?.evidence||'',String(q.confidence),q.status,a?.approvedBy||'',a?.expiresAt||''])}
 return rows.map(r=>r.map(csvCell).join(',')).join('\n')}
export const uid=()=>Math.random().toString(36).slice(2,9)
export const sampleBank:Answer[]=[
{id:'a1',topic:'Encryption at rest',question:'Is customer data encrypted at rest?',answer:'Yes. All customer data is encrypted at rest using AES-256 with managed keys, rotated annually.',evidence:'https://example.com/security/encryption-policy',owner:'Security',approvedBy:'CISO',approvedAt:'2026-11-01',expiresAt:'2027-11-01',keywords:'encryption rest aes256 data storage disk',sample:true},
{id:'a2',topic:'MFA',question:'Do you enforce multi-factor authentication?',answer:'Yes. MFA is enforced for all employee accounts via authenticator app or hardware key; SMS is not permitted.',evidence:'https://example.com/security/access-control',owner:'IT',approvedBy:'CISO',approvedAt:'2026-11-01',expiresAt:'2027-05-01',keywords:'mfa multi factor authentication 2fa login access employees',sample:true},
{id:'a3',topic:'Backups',question:'How often are backups taken and tested?',answer:'Daily encrypted backups retained 35 days; restore drills run quarterly with recorded RTO/RPO.',evidence:'https://example.com/security/backup-policy',owner:'Platform',approvedBy:'CTO',approvedAt:'2026-10-15',expiresAt:'2027-04-15',keywords:'backup restore recovery retention disaster testing schedule',sample:true},
{id:'a4',topic:'Incident response',question:'Do you have an incident response plan?',answer:'Yes. A documented IR plan with 24h customer notification for confirmed breaches, tested annually by tabletop exercise.',evidence:'https://example.com/security/ir-plan',owner:'Security',approvedBy:'CISO',approvedAt:'2026-09-01',expiresAt:'2026-12-01',keywords:'incident response breach notification plan tabletop',sample:true},
{id:'a5',topic:'Data residency',question:'Where is customer data hosted?',answer:'Customer data is hosted in EU (Ireland) region only; no transfers outside the EEA without written consent.',evidence:'https://example.com/legal/dpa',owner:'Legal',approvedBy:'DPO',approvedAt:'2026-11-20',expiresAt:'2027-11-20',keywords:'data residency hosted hosting region location gdpr transfer geographically customer',sample:true}]
export const sampleQs:Q[]=[
{id:'s1',text:'Is data encrypted at rest with AES-256?',section:'Encryption',status:'unanswered',confidence:0},
{id:'s2',text:'Do employees use multi-factor authentication for access?',section:'Access',status:'unanswered',confidence:0},
{id:'s3',text:'What is your backup and restore testing schedule?',section:'Resilience',status:'unanswered',confidence:0},
{id:'s4',text:'Do you hold ISO 27001 certification?',section:'Compliance',status:'unanswered',confidence:0},
{id:'s5',text:'Where is customer data hosted geographically?',section:'Privacy',status:'unanswered',confidence:0}]
