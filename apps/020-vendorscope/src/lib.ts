export type Criticality='critical'|'high'|'medium'|'low'
export interface Vendor{id:string;name:string;domain:string;category:string;owner:string;criticality:Criticality;dataAccess:string;contractEnd:string;reviewDue:string;evidence:{type:string;expiry:string}[];subprocessors:string[];questionnaire:{total:number;answered:number};dmarc?:string;spf?:boolean;checkedAt?:string}
export const uid=()=>Math.random().toString(36).slice(2,10)
export const days=(d:string,now=new Date())=>Math.ceil((new Date(d+'T00:00:00Z').getTime()-now.getTime())/864e5)
export function score(v:Vendor,now=new Date()){
  let s=100;const reasons:string[]=[]
  for(const e of v.evidence){const d=days(e.expiry,now);if(d<0){s-=20;reasons.push(`${e.type} expired ${-d}d ago -20`)}else if(d<=30){s-=8;reasons.push(`${e.type} expires in ${d}d -8`)}}
  if(!v.evidence.length){s-=25;reasons.push('No security evidence on file -25')}
  const rd=days(v.reviewDue,now);if(rd<0){s-=15;reasons.push(`Review overdue ${-rd}d -15`)}else if(rd<=30){s-=5;reasons.push(`Review due in ${rd}d -5`)}
  if(v.questionnaire.total>0){const pct=v.questionnaire.answered/v.questionnaire.total;if(pct<1){const pen=Math.round((1-pct)*20);s-=pen;reasons.push(`Questionnaire ${v.questionnaire.answered}/${v.questionnaire.total} -${pen}`)}}
  else{s-=10;reasons.push('No questionnaire sent -10')}
  if(v.dmarc==='missing'){s-=12;reasons.push('DMARC missing (live check) -12')}
  else if(v.dmarc==='none'){s-=6;reasons.push('DMARC p=none, not enforced -6')}
  else if(v.dmarc==='quarantine'){s-=2;reasons.push('DMARC quarantine -2')}
  if(v.spf===false){s-=6;reasons.push('SPF missing (live check) -6')}
  if(!v.owner){s-=8;reasons.push('No internal owner -8')}
  if(v.subprocessors.length>10){s-=5;reasons.push(`${v.subprocessors.length} subprocessors -5`)}
  s=Math.max(0,Math.min(100,s))
  return{score:s,band:s>=80?'Trusted':s>=60?'Watch':s>=40?'At risk':'Critical',reasons}
}
export function parseDmarc(txt:string[]){const r=txt.find(t=>/v=DMARC1/i.test(t));if(!r)return'missing';const m=r.match(/p\s*=\s*(none|quarantine|reject)/i);return m?m[1].toLowerCase():'missing'}
export async function liveCheck(domain:string){
  const q=async(name:string)=>{const r=await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`,{headers:{accept:'application/dns-json'}});if(!r.ok)throw new Error('DoH '+r.status);const j=await r.json();return(j.Answer||[]).map((a:any)=>String(a.data).replace(/^"|"$/g,''))}
  const[dm,root]=await Promise.all([q('_dmarc.'+domain),q(domain)])
  return{dmarc:parseDmarc(dm),spf:root.some((t:string)=>/v=spf1/i.test(t)),checkedAt:new Date().toISOString()}
}
export function parseCsv(text:string):Vendor[]{
  const lines=text.trim().split(/\r?\n/);if(lines.length<2)return[]
  const head=lines[0].split(',').map(h=>h.trim().toLowerCase())
  return lines.slice(1).filter(Boolean).map(line=>{
    const c=line.split(',').map(x=>x.trim());const g=(k:string)=>c[head.indexOf(k)]||''
    return{id:uid(),name:g('name')||g('vendor'),domain:g('domain'),category:g('category')||'SaaS',owner:g('owner'),criticality:(['critical','high','medium','low'].includes(g('criticality'))?g('criticality'):'medium') as Criticality,dataAccess:g('data')||g('dataaccess'),contractEnd:g('contractend'),reviewDue:g('reviewdue')||new Date(Date.now()+90*864e5).toISOString().slice(0,10),evidence:g('evidence')?[{type:g('evidence'),expiry:g('evidenceexpiry')||g('reviewdue')}]:[],subprocessors:g('subprocessors')?g('subprocessors').split(';').map(s=>s.trim()).filter(Boolean):[],questionnaire:{total:Number(g('qtotal'))||0,answered:Number(g('qanswered'))||0}}
  }).filter(v=>v.name)
}
export const guard=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s
export function toCsv(vs:Vendor[]){return['name,domain,category,owner,criticality,score,band,reviewDue,dmarc',...vs.map(v=>{const r=score(v);return[v.name,v.domain,v.category,v.owner,v.criticality,r.score,r.band,v.reviewDue,v.dmarc||'unchecked'].map(x=>guard(String(x))).join(',')})].join('\n')}
const rel=(n:number)=>new Date(Date.now()+n*864e5).toISOString().slice(0,10)
export const sample=():Vendor[]=>[
 {id:uid(),name:'Stripe (SAMPLE)',domain:'stripe.com',category:'Payments',owner:'Finance IT',criticality:'critical',dataAccess:'Payment tokens',contractEnd:rel(240),reviewDue:rel(120),evidence:[{type:'SOC 2 Type II',expiry:rel(200)},{type:'PCI DSS AOC',expiry:rel(160)}],subprocessors:['AWS','Google Cloud'],questionnaire:{total:120,answered:120}},
 {id:uid(),name:'GitHub (SAMPLE)',domain:'github.com',category:'Dev tools',owner:'Engineering',criticality:'critical',dataAccess:'Source code',contractEnd:rel(90),reviewDue:rel(20),evidence:[{type:'SOC 2 Type II',expiry:rel(25)}],subprocessors:['Microsoft Azure'],questionnaire:{total:80,answered:64}},
 {id:uid(),name:'OldChat (SAMPLE)',domain:'neverssl.com',category:'Support chat',owner:'',criticality:'high',dataAccess:'Customer chats',contractEnd:rel(30),reviewDue:rel(-12),evidence:[{type:'ISO 27001',expiry:rel(-40)}],subprocessors:Array.from({length:14},(_,i)=>'Sub '+(i+1)),questionnaire:{total:100,answered:31}},
]
