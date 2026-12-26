export type Grant={id:string;app:string;email:string;name:string;role:string;admin:boolean;mfa:boolean;external:boolean;employment:string;lastLogin:string;review:string}
export type Finding={id:string;kind:string;severity:'high'|'medium'|'low';detail:string;grantId:string}
export const daysSince=(d:string,now=new Date())=>d?Math.floor((now.getTime()-new Date(d).getTime())/864e5):9999
export function findings(g:Grant[],now=new Date()):Finding[]{const out:Finding[]=[]
 for(const x of g){
  if(x.employment==='leaver')out.push({id:x.id+'-leaver',kind:'Leaver still has access',severity:'high',detail:`${x.email} left but still in ${x.app} (${x.role}) — revoke today`,grantId:x.id})
  if(x.admin&&!x.mfa)out.push({id:x.id+'-mfa',kind:'Admin without MFA',severity:'high',detail:`${x.email} is ${x.app} admin, no MFA`,grantId:x.id})
  else if(!x.mfa)out.push({id:x.id+'-mfa2',kind:'No MFA',severity:'medium',detail:`${x.email} in ${x.app} has no MFA`,grantId:x.id})
  if(daysSince(x.lastLogin,now)>90)out.push({id:x.id+'-dormant',kind:'Dormant 90d+',severity:x.admin?'high':'medium',detail:`${x.email} last login ${x.lastLogin||'never'} in ${x.app}`,grantId:x.id})
  if(x.external)out.push({id:x.id+'-ext',kind:'External user',severity:x.admin?'high':'low',detail:`${x.email} external in ${x.app} (${x.role})`,grantId:x.id})
 }
 const byApp:Record<string,number>={};g.filter(x=>x.admin).forEach(x=>byApp[x.app]=(byApp[x.app]||0)+1)
 for(const[app,n]of Object.entries(byApp))if(n>3)out.push({id:app+'-sprawl',kind:'Admin sprawl',severity:'medium',detail:`${app} has ${n} admins — trim to ≤3`,grantId:''})
 return out.sort((a,b)=>({high:0,medium:1,low:2}[a.severity]-{high:0,medium:1,low:2}[b.severity]))}
export function parseCsv(text:string,app:string):Grant[]{const lines=text.trim().split(/\r?\n/);if(lines.length<2)return[]
 const h=lines[0].split(',').map(s=>s.trim().toLowerCase());const ix=(...n:string[])=>h.findIndex(x=>n.includes(x))
 const ei=ix('email','user','username'),ni=ix('name'),ri=ix('role','permission'),mi=ix('mfa','2fa'),li=ix('last_login','lastlogin','last login'),si=ix('status','employment'),ai=ix('app','application')
 return lines.slice(1).filter(Boolean).map((l,i)=>{const c=l.split(',').map(s=>s.trim());const role=(ri>=0?c[ri]:'member')||'member'
  return{id:Date.now()+'-'+i,app:(ai>=0&&c[ai])||app,email:c[ei]||'',name:ni>=0?c[ni]:'',role,admin:/admin|owner/i.test(role),mfa:mi>=0?/^(yes|true|1|enabled)$/i.test(c[mi]||''):false,external:false,employment:si>=0&&/leaver|left|terminated/i.test(c[si]||'')?'leaver':'active',lastLogin:li>=0?c[li]:'',review:'pending'}}).filter(x=>x.email)}
export const guard=(s:string)=>/^[=+\-@]/.test(s)?"'"+s:s
export function reviewCsv(g:Grant[]):string{return['app,email,role,admin,mfa,employment,last_login,review_decision',...g.map(x=>[x.app,x.email,x.role,x.admin,x.mfa,x.employment,x.lastLogin,x.review].map(v=>guard(String(v))).join(','))].join('\n')}
export const sample:Grant[]=[
 {id:'s1',app:'Slack',email:'priya@company.com',name:'Priya',role:'admin',admin:true,mfa:true,external:false,employment:'active',lastLogin:'2026-12-24',review:'pending'},
 {id:'s2',app:'Slack',email:'rahul@company.com',name:'Rahul',role:'member',admin:false,mfa:false,external:false,employment:'leaver',lastLogin:'2026-08-10',review:'pending'},
 {id:'s3',app:'GitHub',email:'dev@agency.io',name:'Agency Dev',role:'admin',admin:true,mfa:false,external:true,employment:'active',lastLogin:'2026-09-01',review:'pending'},
 {id:'s4',app:'Google Workspace',email:'ops@company.com',name:'Ops',role:'super admin',admin:true,mfa:true,external:false,employment:'active',lastLogin:'2026-12-25',review:'pending'},
 {id:'s5',app:'Notion',email:'intern@company.com',name:'Intern',role:'member',admin:false,mfa:false,external:false,employment:'active',lastLogin:'2026-12-20',review:'pending'}]
