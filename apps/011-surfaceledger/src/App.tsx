import { useEffect, useMemo, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { normalizeDomain,isValidDomain,parseSPF,parseDMARC,danglingRisk,diffHosts,nextAssetState,daysUntil,expirySeverity,riskScore,extractHosts,parseDoH,assetsToCsv,importAssets,uid,cleanTxt,type Asset,type Finding,type Snapshot,type DomainInfo,type Severity } from "./lib";

const KEY="surfaceledger-v1";
interface State{domains:DomainInfo[];assets:Asset[];snapshots:Snapshot[];findings:Finding[]}
const empty:State={domains:[],assets:[],snapshots:[],findings:[]};
const load=():State=>{try{return {...empty,...JSON.parse(localStorage.getItem(KEY)||"{}")}}catch{return empty}};
const nowIso=()=>new Date().toISOString();
const fmt=(iso?:string)=>iso?new Date(iso).toLocaleDateString():"—";
function download(name:string,text:string,type:string){const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)}
async function doh(name:string,type:string){const r=await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,{headers:{accept:"application/dns-json"}});if(!r.ok)throw new Error(`DoH ${r.status}`);return parseDoH(await r.json())}
const datas=(d:any)=>d.answers.map((a:any)=>a.data);
async function notify(title:string,body:string){
  try{
    if(Capacitor.isNativePlatform()){const p=await LocalNotifications.requestPermissions();if(p.display==="granted")await LocalNotifications.schedule({notifications:[{id:Date.now()%100000,title,body,schedule:{at:new Date(Date.now()+500)}}]});}
    else if("Notification" in window){if(Notification.permission==="default")await Notification.requestPermission();if(Notification.permission==="granted")new Notification(title,{body});}
  }catch{}
}
const sampleState=():State=>{
  const now=nowIso();
  const assets:Asset[]=[
    {host:"www.example.com",domain:"example.com",firstSeen:"2025-01-10T00:00:00Z",lastSeen:now,misses:0,state:"present",owner:"Platform",status:"known",notes:"SAMPLE",a:["104.20.23.154"],cname:"",certNotAfter:new Date(Date.now()+120*864e5).toISOString(),issuer:"Sample CA",sample:true},
    {host:"old-blog.example.com",domain:"example.com",firstSeen:"2024-03-01T00:00:00Z",lastSeen:now,misses:0,state:"present",owner:"",status:"new",notes:"SAMPLE dangling shape",a:[],cname:"forgotten-blog.github.io",sample:true},
    {host:"api.example.com",domain:"example.com",firstSeen:"2025-06-01T00:00:00Z",lastSeen:now,misses:1,state:"missing-once",owner:"API team",status:"investigating",notes:"SAMPLE missing once — grace before gone",a:[],cname:"",sample:true},
  ];
  const findings:Finding[]=[
    {id:uid(),domain:"example.com",host:"old-blog.example.com",kind:"dangling",severity:"high",title:"Possible dangling CNAME — old-blog.example.com",detail:"SAMPLE: CNAME → forgotten-blog.github.io, target NXDOMAIN (confirmed). Verify unclaimed before acting.",at:now},
    {id:uid(),domain:"example.com",kind:"dmarc",severity:"low",title:"DMARC p=none — example.com",detail:"SAMPLE: monitoring only.",at:now},
    {id:uid(),domain:"example.com",host:"api.example.com",kind:"disappeared",severity:"info",title:"Missing once — api.example.com",detail:"Single-observation label: grace is 2 misses before gone.",at:now},
  ];
  return {domains:[{root:"example.com",owner:"Platform",attested:true,addedAt:now,lastScan:now,spf:"v=spf1 -all",dmarc:"v=DMARC1; p=none",caa:[],ns:["a.iana-servers.net."],mx:[],sourceNote:"SAMPLE data — add your domain and Scan live for real results."}],assets,snapshots:[{domain:"example.com",at:now,hosts:assets.map(a=>a.host)}],findings};
};

export default function App(){
  const [state,setState]=useState<State>(load);
  const [tab,setTab]=useState<"map"|"assets"|"findings"|"vault">("map");
  const [root,setRoot]=useState(""); const [owner,setOwner]=useState(""); const [attest,setAttest]=useState(false);
  const [busy,setBusy]=useState(""); const [msg,setMsg]=useState(""); const [filter,setFilter]=useState("all"); const [q,setQ]=useState("");
  const [importText,setImportText]=useState("");
  useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(state))},[state]);
  const risk=useMemo(()=>riskScore(state.findings),[state.findings]);
  const assets=state.assets.filter(a=>(filter==="all"||a.state===filter||a.status===filter)&&(a.host.includes(q.toLowerCase())||a.owner.toLowerCase().includes(q.toLowerCase())));

  function addDomain(){
    const r=normalizeDomain(root);
    if(!isValidDomain(r)){setMsg("Enter a valid root domain, e.g. yourcompany.com");return}
    if(!attest){setMsg("Tick the attestation: only scan domains you own or are authorized to monitor.");return}
    if(state.domains.some(d=>d.root===r)){setMsg(r+" is already on the map.");return}
    setState(s=>({...s,domains:[...s.domains,{root:r,owner,attested:true,addedAt:nowIso(),caa:[],ns:[],mx:[]}]}));
    setRoot("");setAttest(false);setMsg(r+" added. Hit Scan live — passive public sources only.");
  }

  async function scan(d:DomainInfo){
    setBusy(d.root);setMsg(`Scanning ${d.root} passively — CT logs, DNS-over-HTTPS, RDAP. No port scan, no probing hosts.`);
    const at=nowIso(); const findings:Finding[]=[];
    const add=(kind:string,severity:Severity,title:string,detail:string,host?:string)=>findings.push({id:uid(),domain:d.root,host,kind,severity,title,detail,at});
    try{
      // CT discovery: Cert Spotter primary (CORS * verified), crt.sh fallback
      let issuances:any[]=[]; let source="Cert Spotter CT";
      try{
        const r=await fetch(`https://api.certspotter.com/v1/issuances?domain=${d.root}&include_subdomains=true&expand=dns_names&expand=issuer`);
        if(!r.ok)throw new Error(String(r.status)); issuances=await r.json();
      }catch{
        source="crt.sh CT (fallback)";
        const r=await fetch(`https://crt.sh/?q=%25.${d.root}&output=json`);
        if(!r.ok)throw new Error("CT sources unavailable ("+r.status+") — try again later; DNS checks still possible manually.");
        const rows=await r.json();
        issuances=rows.map((x:any)=>({dns_names:String(x.name_value||"").split("\n"),not_before:x.not_before,not_after:x.not_after,issuer:{name:x.issuer_name}}));
      }
      const hosts=extractHosts(issuances,d.root);
      const hostNames=hosts.map(h=>h.host);
      const prevSnap=[...state.snapshots].reverse().find(s=>s.domain===d.root);
      const diff=prevSnap?diffHosts(prevSnap.hosts,hostNames):{added:[],removed:[],kept:hostNames};
      if(prevSnap) diff.added.forEach(h=>add("new-subdomain","info",`New subdomain — ${h}`,"Appeared in CT since last snapshot. Confirm it is yours and owned.",h));
      // DNS root records
      const [aRec,aaaa,mx,txt,ns,caa,dmarcTxt]=await Promise.all([
        doh(d.root,"A"),doh(d.root,"AAAA"),doh(d.root,"MX"),doh(d.root,"TXT"),doh(d.root,"NS"),doh(d.root,"CAA"),doh("_dmarc."+d.root,"TXT")
      ]);
      const spf=parseSPF(datas(txt)); const dmarc=parseDMARC(datas(dmarcTxt));
      if(!spf.present)add("spf","medium",`Missing SPF — ${d.root}`,spf.reason);
      else if(spf.weak)add("spf","medium",`Weak SPF — ${d.root}`,spf.reason+" Record: "+spf.record);
      if(!dmarc.present)add("dmarc","medium",`Missing DMARC — ${d.root}`,dmarc.reason);
      else if(dmarc.weak)add("dmarc","low",`DMARC p=none — ${d.root}`,dmarc.reason);
      if(!caa.answers.length)add("caa","low",`No CAA record — ${d.root}`,"Any CA may issue for this domain. CAA restricts issuers.");
      if(hostNames.some(h=>h.startsWith("*.")))add("wildcard","info",`Wildcard certificate seen — *.${d.root}`,"Wildcard certs widen blast radius if a key leaks.");
      // RDAP expiry
      let domainExpiry:string|undefined,registrar:string|undefined;
      try{
        const r=await fetch(`https://rdap.org/domain/${d.root}`,{headers:{accept:'application/rdap+json'}}); if(!r.ok)throw new Error('RDAP '+r.status); const j=await r.json();
        domainExpiry=(j.events||[]).find((e:any)=>e.eventAction==="expiration")?.eventDate;
        registrar=(j.entities||[]).find((e:any)=>(e.roles||[]).includes("registrar"))?.vcardArray?.[1]?.find((x:any)=>x[0]==="fn")?.[3];
        const dd=daysUntil(domainExpiry); const sev=expirySeverity("domain",dd);
        if(sev&&dd!==null)add("domain-expiry",sev,`Domain expires in ${dd}d — ${d.root}`,`RDAP expiration ${fmt(domainExpiry)}. Renewal failure = total outage + takeover risk.`);
      }catch{/* RDAP optional */}
      // Per-host DNS (cap 60 to be polite; label cap)
      const capped=hosts.slice(0,60);
      const checked=new Map<string,{a:string[];cname:string}>();
      for(let i=0;i<capped.length;i+=8){
        await Promise.all(capped.slice(i,i+8).map(async h=>{
          const bare=h.host.replace(/^\*\./,"");
          try{
            const [ha,hc]=await Promise.all([doh(bare,"A"),doh(bare,"CNAME")]);
            const cname=datas(hc)[0]||""; checked.set(h.host,{a:datas(ha),cname});
            if(cname){
              const target=cname.replace(/\.$/,"");
              const [ta]=await Promise.all([doh(target,"A")]);
              const riskD=danglingRisk(cname,ta.status,ta.answers.length>0);
              if(riskD.risk==="high")add("dangling","high",`Dangling CNAME — ${h.host}`,riskD.reason+` Confidence: ${riskD.confidence}.`,h.host);
              else if(riskD.risk==="medium")add("dangling","medium",`Possible dangling CNAME — ${h.host}`,riskD.reason+` Confidence: ${riskD.confidence}.`,h.host);
            }
          }catch{checked.set(h.host,{a:[],cname:""})}
          const cd=daysUntil(h.notAfter); const sev=expirySeverity("cert",cd);
          if(sev&&cd!==null)add("cert-expiry",sev,cd<0?`Cert expired — ${h.host}`:`Cert expires in ${cd}d — ${h.host}`,`Latest CT cert not_after ${fmt(h.notAfter)}${h.issuer?`, issuer ${h.issuer}`:""}. CT shows issued certs, not necessarily the one served.`,h.host);
        }));
      }
      setState(s=>{
        const prevAssets=s.assets.filter(a=>a.domain===d.root&&!a.sample);
        const otherAssets=s.assets.filter(a=>a.domain!==d.root);
        const byHost=new Map(prevAssets.map(a=>[a.host,a]));
        const next:Asset[]=[];
        for(const h of hosts){
          const base=nextAssetState(byHost.get(h.host),true,at,h.host,d.root);
          const chk=checked.get(h.host);
          next.push({...base,firstSeen:byHost.get(h.host)?.firstSeen||h.first||at,a:chk?.a||base.a,cname:chk?.cname||"",certNotAfter:h.notAfter,issuer:h.issuer});
          byHost.delete(h.host);
        }
        for(const [,old] of byHost){
          const gone=nextAssetState(old,false,at,old.host,d.root);
          next.push(gone);
          if(gone.state==="gone")findings.push({id:uid(),domain:d.root,host:old.host,kind:"disappeared",severity:"medium",title:`Disappeared — ${old.host}`,detail:"Missing from CT/DNS for 2 consecutive scans (grace applied). Confirm decommissioned, not hijacked or forgotten.",at});
          else findings.push({id:uid(),domain:d.root,host:old.host,kind:"missing-once",severity:"info",title:`Missing once — ${old.host}`,detail:"Single-observation label — one more miss before it is called gone.",at});
        }
        const domains=s.domains.map(x=>x.root===d.root?{...x,lastScan:at,domainExpiry,registrar,spf:spf.record,dmarc:dmarc.record,caa:datas(caa).map(cleanTxt),ns:datas(ns),mx:datas(mx),sourceNote:`${source} + Cloudflare DoH + RDAP · ${hosts.length} hosts in CT${hosts.length>60?", DNS-checked first 60":""} · A ${datas(aRec).join(", ")||"—"} AAAA ${datas(aaaa).length}`}:x);
        // replace this domain's findings, keep suppressed flags by kind+host
        const suppressed=new Set(s.findings.filter(f=>f.domain===d.root&&f.suppressed).map(f=>f.kind+"|"+(f.host||"")));
        findings.forEach(f=>{if(suppressed.has(f.kind+"|"+(f.host||"")))f.suppressed=true});
        return {domains,assets:[...otherAssets,...next],snapshots:[...s.snapshots,{domain:d.root,at,hosts:hostNames}],findings:[...s.findings.filter(f=>f.domain!==d.root),...findings]};
      });
      const high=findings.filter(f=>f.severity==="high").length;
      setMsg(`Scan done: ${hosts.length} hosts in CT, ${findings.length} findings (${high} high)${prevSnap?`, +${diff.added.length} new / −${diff.removed.length} removed vs last snapshot`:" — first snapshot saved, next scan diffs against it"}.`);
      if(high)notify("SurfaceLedger: high findings",`${d.root}: ${high} high-severity finding(s).`);
    }catch(e:any){setMsg("Scan failed: "+(e?.message||e)+" — nothing was faked; previous data kept.");}
    setBusy("");
  }

  const report=()=>{
    const lines=[`SurfaceLedger report — ${new Date().toLocaleString()}`,"Passive public sources only (CT logs, DNS-over-HTTPS, RDAP). No port scanning or probing.","",`Risk score ${risk.score}/100 (${risk.formula})`,`High ${risk.counts.high} · Medium ${risk.counts.medium} · Low ${risk.counts.low} · Info ${risk.counts.info}`,""];
    state.domains.forEach(d=>{lines.push(`## ${d.root} owner=${d.owner||"—"} lastScan=${d.lastScan||"never"} expiry=${d.domainExpiry||"unknown"}`);lines.push(`SPF: ${d.spf||"missing"} | DMARC: ${d.dmarc||"missing"} | CAA: ${d.caa.join("; ")||"none"}`)});
    lines.push("","## Findings");state.findings.forEach(f=>lines.push(`[${f.severity.toUpperCase()}] ${f.title} — ${f.detail}${f.suppressed?" (suppressed)":""}`));
    lines.push("","## Assets");state.assets.forEach(a=>lines.push(`${a.host} ${a.state} owner=${a.owner||"—"} first=${fmt(a.firstSeen)} last=${fmt(a.lastSeen)} cname=${a.cname||"—"}`));
    download("surfaceledger-report.txt",lines.join("\n"),"text/plain");
  };

  return <div className="wrap">
    <header>
      <div className="logo" aria-hidden>◎</div>
      <div className="grow"><h1>SURFACELEDGER</h1><p>What does the internet see of your company — forgotten subdomains, expiring certs, weak email DNS, new assets since last check?</p></div>
      <nav>
        {(["map","assets","findings","vault"] as const).map(t=><button key={t} className={tab===t?"on":""} onClick={()=>setTab(t)}>{t==="map"?"Map Room":t==="assets"?"Assets":t==="findings"?`Findings (${state.findings.filter(f=>!f.suppressed).length})`:"Vault"}</button>)}
      </nav>
    </header>
    <div className="contour" aria-hidden/>
    <p className="honest"><b>Passive only.</b> Public CT logs + DNS-over-HTTPS + RDAP from this device. No port scanning, no exploitation, no probing your hosts. CT is historical — a host in CT may be long dead; first/last seen shown. Noise destroys trust: diff-first, 2-miss grace, every rule labelled and suppressible.</p>
    {msg&&<p className="msg" role="status">{msg}</p>}

    {tab==="map"&&<>
      <section className="stats">
        <div className="stat"><b>{risk.score}</b><span>risk /100</span><small>{risk.formula}</small></div>
        <div className="stat high"><b>{risk.counts.high}</b><span>high</span><small>dangling · expired/≤7d cert · domain ≤30d</small></div>
        <div className="stat med"><b>{risk.counts.medium}</b><span>medium</span><small>cert ≤30d · missing SPF/DMARC · gone</small></div>
        <div className="stat"><b>{state.assets.filter(a=>a.state==="present").length}</b><span>assets present</span><small>{state.domains.length} domain(s) charted</small></div>
      </section>
      <section className="card">
        <h2>Chart a domain</h2>
        <div className="row">
          <input placeholder="yourcompany.com" value={root} onChange={e=>setRoot(e.target.value)} onKeyDown={e=>e.key==="Enter"&&addDomain()}/>
          <input placeholder="Owner (optional)" value={owner} onChange={e=>setOwner(e.target.value)}/>
          <button className="primary" onClick={addDomain}>Add domain</button>
          {!state.domains.length&&<button onClick={()=>setState(sampleState())}>Load SAMPLE map</button>}
        </div>
        <label className="attest"><input type="checkbox" checked={attest} onChange={e=>setAttest(e.target.checked)}/> I own this domain or am authorized to monitor it. Passive public-source checks only.</label>
      </section>
      {state.domains.map(d=>{
        const dAssets=state.assets.filter(a=>a.domain===d.root);
        const dFind=state.findings.filter(f=>f.domain===d.root&&!f.suppressed);
        const snaps=state.snapshots.filter(s=>s.domain===d.root);
        const lastDiff=snaps.length>=2?diffHosts(snaps[snaps.length-2].hosts,snaps[snaps.length-1].hosts):null;
        return <section className="card domain" key={d.root}>
          <div className="row between"><h2>📍 {d.root}</h2><button className="primary" disabled={busy===d.root} onClick={()=>scan(d)}>{busy===d.root?"Scanning…":"Scan live (passive)"}</button></div>
          <p className="meta">Owner {d.owner||"—"} · last scan {d.lastScan?new Date(d.lastScan).toLocaleString():"never"} · domain expiry {fmt(d.domainExpiry)}{daysUntil(d.domainExpiry)!==null?` (${daysUntil(d.domainExpiry)}d)`:""} {d.registrar?`· ${d.registrar}`:""}</p>
          <p className="meta">SPF {d.spf||"missing"}<br/>DMARC {d.dmarc||"missing"}<br/>CAA {d.caa.join(" · ")||"none"} · NS {d.ns.join(", ")||"—"} · MX {d.mx.join(", ")||"—"}</p>
          {d.sourceNote&&<p className="meta">{d.sourceNote}</p>}
          <p className="meta">{dAssets.length} assets · {dFind.length} active findings · {snaps.length} snapshot(s){lastDiff?` · last diff +${lastDiff.added.length} new / −${lastDiff.removed.length} removed`:""}</p>
          <div className="pins">{dAssets.slice(0,40).map(a=><span key={a.host} className={"pin "+a.state} title={`${a.host} ${a.state}`}>📍{a.host.replace("."+d.root,"")||"@"}</span>)}{dAssets.length>40&&<span className="pin">+{dAssets.length-40} more in Assets</span>}</div>
        </section>})}
      {!!state.findings.length&&<section className="card"><h2>Top findings</h2>{[...state.findings].filter(f=>!f.suppressed).sort((a,b)=>({high:0,medium:1,low:2,info:3}[a.severity]-{high:0,medium:1,low:2,info:3}[b.severity])).slice(0,6).map(f=><p key={f.id}><span className={"sev "+f.severity}>{f.severity}</span> <b>{f.title}</b><br/><span className="meta">{f.detail}</span></p>)}<button onClick={()=>setTab("findings")}>All findings →</button></section>}
    </>}

    {tab==="assets"&&<section className="card">
      <h2>Asset ledger</h2>
      <div className="row"><input placeholder="Search host or owner" value={q} onChange={e=>setQ(e.target.value)}/>
      {["all","present","missing-once","gone","new","investigating","ignored"].map(f=><button key={f} className={filter===f?"on":""} onClick={()=>setFilter(f)}>{f}</button>)}</div>
      {!assets.length&&<p className="meta">No assets yet — chart a domain and Scan live, or import CSV in Vault.</p>}
      <div className="tablewrap"><table><thead><tr><th>Host</th><th>State</th><th>First → last seen</th><th>A / CNAME</th><th>Cert</th><th>Owner / status / notes</th></tr></thead>
      <tbody>{assets.map(a=><tr key={a.domain+a.host}>
        <td className="mono">{a.host}{a.sample?" SAMPLE":""}</td>
        <td><span className={"sev "+(a.state==="present"?"info":a.state==="gone"?"medium":"low")}>{a.state}</span>{a.misses?` ×${a.misses} miss`:""}</td>
        <td>{fmt(a.firstSeen)} → {fmt(a.lastSeen)}</td>
        <td className="mono">{a.a.join(", ")||"—"}{a.cname?<><br/>→ {a.cname}</>:""}</td>
        <td>{fmt(a.certNotAfter)}{daysUntil(a.certNotAfter)!==null?` (${daysUntil(a.certNotAfter)}d)`:""}<br/><span className="meta">{a.issuer||""}</span></td>
        <td><input className="mini" placeholder="owner" value={a.owner} onChange={e=>setState(s=>({...s,assets:s.assets.map(x=>x.host===a.host&&x.domain===a.domain?{...x,owner:e.target.value}:x)}))}/>
        <select value={a.status} onChange={e=>setState(s=>({...s,assets:s.assets.map(x=>x.host===a.host&&x.domain===a.domain?{...x,status:e.target.value as Asset["status"]}:x)}))}>
          {["new","known","investigating","ignored"].map(o=><option key={o}>{o}</option>)}</select>
        <input className="mini" placeholder="notes" value={a.notes} onChange={e=>setState(s=>({...s,assets:s.assets.map(x=>x.host===a.host&&x.domain===a.domain?{...x,notes:e.target.value}:x)}))}/></td>
      </tr>)}</tbody></table></div>
    </section>}

    {tab==="findings"&&<section className="card">
      <h2>Findings — transparent rules</h2>
      <p className="meta">High: dangling confirmed · cert expired/≤7d · domain ≤30d. Medium: cert ≤30d · missing SPF/DMARC · disappeared (2 misses). Low: DMARC p=none · missing CAA. Info: new subdomain · missing once · wildcard. Suppress keeps the rule visible but out of the score.</p>
      {!state.findings.length&&<p className="meta">No findings yet — scan a domain.</p>}
      {[...state.findings].sort((a,b)=>({high:0,medium:1,low:2,info:3}[a.severity]-{high:0,medium:1,low:2,info:3}[b.severity])).map(f=><div className={"finding "+(f.suppressed?"supp":"")} key={f.id}>
        <span className={"sev "+f.severity}>{f.severity}</span> <b>{f.title}</b> <span className="meta">{fmt(f.at)}</span>
        <p>{f.detail}</p>
        <button onClick={()=>setState(s=>({...s,findings:s.findings.map(x=>x.id===f.id?{...x,suppressed:!x.suppressed}:x)}))}>{f.suppressed?"Unsuppress":"Suppress"}</button>
      </div>)}
    </section>}

    {tab==="vault"&&<section className="card">
      <h2>Vault — import / export / report</h2>
      <div className="row">
        <button onClick={()=>download("surfaceledger-assets.csv",assetsToCsv(state.assets),"text/csv")}>Export assets CSV</button>
        <button onClick={report}>Printable report (.txt)</button>
        <button onClick={()=>window.print()}>Print this view</button>
        <button onClick={()=>download("surfaceledger-backup.json",JSON.stringify(state,null,2),"application/json")}>JSON backup</button>
        <label className="filebtn">Restore JSON<input type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];if(!f)return;try{setState({...empty,...JSON.parse(await f.text())});setMsg("Backup restored.")}catch{setMsg("That JSON did not parse.")}}}/></label>
      </div>
      <h3>Import assets CSV</h3>
      <p className="meta">Columns: host,domain,state,status,owner,first_seen,last_seen,a_records,cname,cert_not_after,issuer,notes. Preview count before applying; existing hosts updated, never duplicated.</p>
      <textarea rows={6} placeholder={"host,domain,owner\napi.yourcompany.com,yourcompany.com,API team"} value={importText} onChange={e=>setImportText(e.target.value)}/>
      <div className="row"><span className="meta">{importText?importAssets(importText,nowIso()).length+" valid row(s)":""}</span>
      <button className="primary" onClick={()=>{const rows=importAssets(importText,nowIso());if(!rows.length){setMsg("No valid asset rows found.");return}setState(s=>{const map=new Map(s.assets.map(a=>[a.domain+"|"+a.host,a]));rows.forEach(r=>map.set(r.domain+"|"+r.host,{...map.get(r.domain+"|"+r.host),...r}));const domains=[...s.domains];rows.forEach(r=>{if(!domains.some(d=>d.root===r.domain))domains.push({root:r.domain,owner:"",attested:true,addedAt:nowIso(),caa:[],ns:[],mx:[],sourceNote:"Imported via CSV"})});return {...s,assets:[...map.values()],domains}});setMsg(rows.length+" asset(s) imported.");setImportText("")}}>Import CSV</button></div>
      <h3>Snapshots</h3>
      {state.snapshots.slice(-10).reverse().map((s,i)=><p className="meta" key={i}>{s.domain} · {new Date(s.at).toLocaleString()} · {s.hosts.length} hosts</p>)}
      <h3>Alerts</h3><p className="meta">High findings notify while the app is open (Android + web). No background monitoring in v1 — closed time is simply not observed.</p>
      <button className="danger" onClick={()=>{if(confirm("Clear all SurfaceLedger data on this device?"))setState(empty)}}>Clear all data</button>
    </section>}
    <footer>SurfaceLedger v0.1.0 · local-first, no login · passive public sources only · data stays on this device</footer>
  </div>;
}
