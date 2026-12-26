export type Answer={id:string;topic:string;question:string;answer:string;evidence:string;owner:string;approvedBy:string;approvedAt:string;expiresAt:string;keywords:string;sample?:boolean}
export type GapReason='no-approved-answer'|'only-expired-answer'|'low-confidence'|'ambiguous-match'|'answer-expired'|'answer-removed'|'marked-by-reviewer'
export type Q={id:string;text:string;section:string;status:'unanswered'|'matched'|'approved'|'gap';answerId?:string;confidence:number;reviewer?:string;gapReason?:GapReason;matchedTerms?:string[];ambiguous?:boolean}
export type Match={a:Answer;score:number;label:'High'|'Medium'|'Low';matchedTerms:string[];runnerUp:{topic:string;score:number}|null;ambiguous:boolean}

const STOP=new Set('do you your the a an is are have has how what when where which who with for and or to of in on at by we our us it this that be been can could please describe provide list state does did will would should there their they them from into about any all each per via within often used using use required require perform performed ensure maintain conduct handle receive enforce enforced support supported'.split(' '))
const SYN:Record<string,string>={encrypted:'encrypt',encryption:'encrypt',encrypting:'encrypt',authentication:'auth',authenticate:'auth',authenticated:'auth',multifactor:'mfa',backups:'backup',restores:'restore',certification:'certified',certifications:'certified',employees:'employee',customers:'customer',hosted:'hosting',hosts:'hosting',geographically:'location',vulnerabilities:'vulnerability',scanning:'scan',scans:'scan',patching:'patch',patches:'patch',subprocessors:'subprocessor',processors:'subprocessor',policies:'policy',controls:'control',keys:'key',logs:'log',rights:'right',reviews:'review',assessments:'assessment',findings:'finding'}
export function stem(w:string){if(SYN[w])return SYN[w];let s=w;for(const suf of['ing','ed','es','s'])if(s.length>5&&s.endsWith(suf)){s=s.slice(0,-suf.length);break}return SYN[s]||s}
export const tokens=(s:string)=>{const raw=s.toLowerCase().replace(/multi[-\s]factor/g,'mfa').replace(/two[-\s]factor/g,'mfa').replace(/[^a-z0-9 ]/g,' ').split(/\s+/).filter(w=>w.length>2&&!STOP.has(w));return[...new Set(raw.map(stem))]}
const CONFLICTS:[string,string][]=[['transit','rest'],['rest','transit']]
export const iso=(d:Date)=>d.toISOString().slice(0,10)
export const todayIso=()=>iso(new Date())
export const daysUntil=(date:string,today=todayIso())=>date?Math.round((Date.parse(date+'T00:00:00Z')-Date.parse(today+'T00:00:00Z'))/864e5):null
export const stale=(a:Answer,today=todayIso())=>!!a.expiresAt&&a.expiresAt<today
export const expiringSoon=(a:Answer,days=30,today=todayIso())=>{const d=daysUntil(a.expiresAt,today);return d!==null&&d>=0&&d<=days}
export const expiryLabel=(a:Answer,today=todayIso())=>{const d=daysUntil(a.expiresAt,today);if(d===null)return'no expiry set';if(d<0)return`expired ${-d}d ago`;if(d===0)return'expires today';return`expires in ${d}d`}
export const confidenceLabel=(score:number):Match['label']=>score>=75?'High':score>=50?'Medium':'Low'

function scoreAgainst(qt:string[],a:Answer){const kw=tokens(a.keywords+' '+a.topic+' '+a.question)
 if(CONFLICTS.some(([x,y])=>qt.includes(x)&&kw.includes(y)&&!kw.includes(x)))return{score:0,terms:[] as string[]}
 const terms=qt.filter(t=>kw.includes(t))
 let score=qt.length?Math.round(terms.length/qt.length*100):0
 if(terms.length===1&&qt.length>1)score=Math.min(score,45)
 return{score,terms}}

// A single shared generic word ("data", "employee", "access") is not a match:
// require 2+ matched terms, a very short question, or one distinctive term.
const DISTINCTIVE=new Set('tls mfa aes256 subprocessor rto rpo'.split(' '))
const GENERIC=new Set('data customer employee access security policy system information service network user account management'.split(' '))
function validMatch(qt:string[],s:{score:number;terms:string[]}){
 if(s.score<25||!s.terms.length)return false
 if(s.terms.length>=2)return true
 if(qt.length===1)return !GENERIC.has(s.terms[0])
 return DISTINCTIVE.has(s.terms[0])}
export function diagnose(q:string,bank:Answer[],today=todayIso()):{match:Match|null;reason?:GapReason;bestScore:number;expiredTopic?:string}{
 const qt=tokens(q);const scored=bank.map(a=>({a,...scoreAgainst(qt,a)})).sort((x,y)=>y.score-x.score)
 const live=scored.filter(s=>!stale(s.a,today)&&validMatch(qt,s));const best=live[0];const runner=live[1]
 if(best&&best.score>=25){const ambiguous=!!runner&&runner.score>=25&&best.score-runner.score<=10
  if(ambiguous&&best.score<75)return{match:null,reason:'ambiguous-match',bestScore:best.score}
  const score=ambiguous?Math.min(best.score,69):best.score
  return{bestScore:score,match:{a:best.a,score,label:confidenceLabel(score),matchedTerms:best.terms,runnerUp:runner&&runner.score>0?{topic:runner.a.topic,score:runner.score}:null,ambiguous}}}
 const liveAll=scored.filter(s=>!stale(s.a,today)&&s.score>=25)
 if(liveAll.length>1&&liveAll[0].score-liveAll[1].score<=10)return{match:null,reason:'ambiguous-match',bestScore:liveAll[0].score}
 const expired=scored.find(s=>stale(s.a,today)&&s.score>=25&&validMatch(qt,s))
 if(expired)return{match:null,reason:'only-expired-answer',bestScore:best?.score||0,expiredTopic:expired.a.topic}
 const weak=scored.find(x=>!stale(x.a,today)&&x.score>0)
 return{match:null,reason:weak?'low-confidence':'no-approved-answer',bestScore:weak?.score||0}}
export const match=(q:string,bank:Answer[],today=todayIso())=>diagnose(q,bank,today).match

export function applyMatch(qs:Q[],bank:Answer[],today=todayIso()):Q[]{return qs.map(q=>{
 const current=bank.find(a=>a.id===q.answerId)
 if(q.status==='approved'&&current&&!stale(current,today))return q
 const d=diagnose(q.text,bank,today)
 if(d.match)return{...q,status:'matched' as const,answerId:d.match.a.id,confidence:d.match.score,matchedTerms:d.match.matchedTerms,ambiguous:d.match.ambiguous,gapReason:undefined}
 const reason:GapReason=q.status==='approved'&&q.answerId&&!current?'answer-removed':q.status==='approved'&&current&&stale(current,today)?'answer-expired':d.reason!
 return{...q,status:'gap' as const,answerId:undefined,confidence:0,matchedTerms:[],ambiguous:false,gapReason:reason}})}
export const gapText=(q:Q)=>({'no-approved-answer':'No approved answer in the bank — a human must write and approve one.',
 'only-expired-answer':'Only an expired answer matches — it must be re-approved before use.',
 'low-confidence':'Closest approved answer is too weak a match to use safely.',
 'ambiguous-match':'Two approved answers match about equally well — a human must pick, so none was auto-filled.',
 'answer-expired':'The previously approved answer has expired — re-approval required.',
 'answer-removed':'The approved answer was retired from the bank.',
 'marked-by-reviewer':'Marked as a gap by the reviewer.'} as Record<GapReason,string>)[q.gapReason||'no-approved-answer']

function splitCsvLine(l:string):string[]{const out:string[]=[];let cur='',quoted=false
 for(let i=0;i<l.length;i++){const c=l[i];if(c==='"'){if(quoted&&l[i+1]==='"'){cur+='"';i++}else quoted=!quoted}
  else if(c===','&&!quoted){out.push(cur);cur=''}else cur+=c}out.push(cur);return out.map(s=>s.trim())}
const QUESTION_START=/^(do|does|did|is|are|was|were|how|what|when|where|which|who|can|could|will|would|please|describe|list|provide)\b/i
export function parseQuestions(text:string):Q[]{const seen=new Set<string>();const out:Q[]=[]
 for(const raw of text.split(/\r?\n/)){const l=raw.trim().replace(/^(q\s*)?\d+[.)]\s*/i,'');if(!l||/^section\s*,\s*question/i.test(l))continue
  const parts=splitCsvLine(l);const first=parts[0]||''
  const hasSec=parts.length>1&&first.length>0&&first.length<40&&!first.includes('?')&&first.split(/\s+/).length<=3&&!QUESTION_START.test(first)
  const qtext=(hasSec?parts.slice(1).join(', '):l).trim();const key=qtext.toLowerCase()
  if(!qtext||seen.has(key))continue;seen.add(key)
  out.push({id:'q'+Date.now()+'-'+out.length,text:qtext,section:hasSec?first:'General',status:'unanswered',confidence:0})}
 return out}

export const csvCell=(s:string)=>{let v=String(s??'');if(/^\s*[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"'}
export function exportCsv(qs:Q[],bank:Answer[],today=todayIso()){const rows=[['Section','Question','Answer','Evidence','Confidence %','Confidence','Status','Approved by','Answer expires','Matched terms','Gap reason']]
 for(const q of qs){const a=bank.find(x=>x.id===q.answerId);const usable=a&&!stale(a,today)&&q.status!=='gap'
  rows.push([q.section,q.text,usable?a.answer:'',usable?a.evidence:'',String(usable?q.confidence:0),usable?confidenceLabel(q.confidence):'',q.status,usable?a.approvedBy:'',usable?a.expiresAt:'',(q.matchedTerms||[]).join(' '),q.status==='gap'?gapText(q):''])}
 return rows.map(r=>r.map(csvCell).join(',')).join('\n')}
export const safeUrl=(u:string)=>/^https?:\/\//i.test(u||'')?u:''
export const uid=()=>Math.random().toString(36).slice(2,9)

const rel=(base:Date,days:number)=>{const d=new Date(base);d.setUTCDate(d.getUTCDate()+days);return iso(d)}
export function makeSampleBank(base=new Date()):Answer[]{const A=(id:string,topic:string,question:string,answer:string,evidence:string,owner:string,approvedBy:string,approvedDaysAgo:number,expiresInDays:number,keywords:string):Answer=>({id,topic,question,answer,evidence,owner,approvedBy,approvedAt:rel(base,-approvedDaysAgo),expiresAt:rel(base,expiresInDays),keywords,sample:true})
 return[
 A('a1','Encryption at rest','Is customer data encrypted at rest?','Yes. All customer data is encrypted at rest using AES-256 with managed keys, rotated annually.','https://example.com/security/encryption-policy','Security','CISO',55,310,'encryption rest aes256 aes 256 data storage disk keys'),
 A('a2','Encryption in transit','Is data encrypted in transit?','Yes. All traffic uses TLS 1.3 (TLS 1.2 minimum); HSTS is enforced and certificates auto-renew.','https://example.com/security/transport-security','Platform','CISO',40,325,'encryption transit tls https transport certificate network traffic api'),
 A('a3','MFA','Do you enforce multi-factor authentication?','Yes. MFA is enforced for all employee accounts via authenticator app or hardware key; SMS is not permitted.','https://example.com/security/access-control','IT','CISO',170,18,'mfa multi factor authentication 2fa login access employee enforced'),
 A('a4','Backups','How often are backups taken and tested?','Daily encrypted backups retained 35 days; restore drills run quarterly with recorded RTO/RPO.','https://example.com/security/backup-policy','Platform','CTO',70,110,'backup restore recovery retention disaster testing schedule rto rpo'),
 A('a5','Incident response','Do you have an incident response plan?','Yes. A documented IR plan with 24h customer notification for confirmed breaches, tested annually by tabletop exercise.','https://example.com/security/ir-plan','Security','CISO',115,-21,'incident response breach notification plan tabletop'),
 A('a6','Data residency','Where is customer data hosted?','Customer data is hosted in the EU (Ireland) region only; no transfers outside the EEA without written consent.','https://example.com/legal/dpa','Legal','DPO',35,330,'data residency hosting region location gdpr transfer customer ireland eea'),
 A('a7','Vulnerability management','How do you scan for and patch vulnerabilities?','Weekly authenticated vulnerability scans; critical patches applied within 7 days, high within 30 days, tracked to closure.','https://example.com/security/vuln-management','Security','CISO',25,340,'vulnerability scan patch remediation cve critical weekly'),
 A('a8','Subprocessors','Do you use subprocessors?','Yes. A current subprocessor list is published with 30 days notice before changes; each is under a DPA.','https://example.com/legal/subprocessors','Legal','DPO',60,305,'subprocessor vendor third party dpa list notice')]}
export const sampleBank:Answer[]=makeSampleBank()
export const sampleQs:Q[]=[
{id:'s1',text:'Is data encrypted at rest with AES-256?',section:'Encryption',status:'unanswered',confidence:0},
{id:'s2',text:'Is customer data encrypted in transit using TLS?',section:'Encryption',status:'unanswered',confidence:0},
{id:'s3',text:'Do employees use multi-factor authentication for access?',section:'Access',status:'unanswered',confidence:0},
{id:'s4',text:'What is your backup and restore testing schedule?',section:'Resilience',status:'unanswered',confidence:0},
{id:'s5',text:'Do you have an incident response plan for breaches?',section:'Incident Response',status:'unanswered',confidence:0},
{id:'s6',text:'Do you hold ISO 27001 certification?',section:'Compliance',status:'unanswered',confidence:0},
{id:'s7',text:'Where is customer data hosted geographically?',section:'Privacy',status:'unanswered',confidence:0},
{id:'s8',text:'How often do you scan for vulnerabilities and patch critical findings?',section:'Vulnerability Management',status:'unanswered',confidence:0}]
