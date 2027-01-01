import { useEffect, useMemo, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { normalizeDomain,isValidDomain,parseSPF,parseDMARC,danglingRisk,diffHosts,nextAssetState,daysUntil,expirySeverity,riskScore,extractHosts,parseDoH,assetsToCsv,importAssets,uid,cleanTxt,isScanned,isSampleDomain,findingsForRisk,NOT_SCANNED,isNullMx,cleanCaa,purgeSamples,hasSampleState,registrableDomain,isValidIpv4,parseInternetDb,internetDbFindings,DKIM_SELECTORS,parseDkim,parseMtaSts,makeBackup,parseBackup,VERSION,type Asset,type Finding,type Snapshot,type DomainInfo,type Severity } from "./lib";

const KEY="perimetermap-v1"; const OLD_KEY="surfaceledger-v1"; // pre-rename key, migrated on load
interface State{domains:DomainInfo[];assets:Asset[];snapshots:Snapshot[];findings:Finding[]}
const empty:State={domains:[],assets:[],snapshots:[],findings:[]};
const load=():State=>{try{return {...empty,...JSON.parse(localStorage.getItem(KEY)||localStorage.getItem(OLD_KEY)||"{}")}}catch{return empty}};
const nowIso=()=>new Date().toISOString();
const fmt=(iso?:string)=>iso?new Date(iso).toLocaleDateString():"—";
function download(name:string,text:string,type:string){const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)}
async function fetchT(url:string,opts:RequestInit={},ms=15000){const c=new AbortController();const id=setTimeout(()=>c.abort(),ms);try{return await fetch(url,{...opts,signal:c.signal})}finally{clearTimeout(id)}}
async function doh(name:string,type:string){const r=await fetchT(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`,{headers:{accept:"application/dns-json"}},10000);if(!r.ok)throw new Error(`DoH ${r.status}`);return parseDoH(await r.json())}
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
    {id:uid(),domain:"example.com",host:"old-blog.example.com",kind:"dangling",severity:"high",title:"Possible dangling CNAME — old-blog.example.com",sample:true,detail:"SAMPLE: CNAME → forgotten-blog.github.io, target NXDOMAIN (confirmed). Verify unclaimed before acting.",at:now},
    {id:uid(),domain:"example.com",kind:"dmarc",severity:"low",title:"DMARC p=none — example.com",sample:true,detail:"SAMPLE: monitoring only.",at:now},
    {id:uid(),domain:"example.com",host:"api.example.com",kind:"disappeared",severity:"info",title:"Missing once — api.example.com",sample:true,detail:"Single-observation label: grace is 2 misses before gone.",at:now},
  ];
  return {domains:[{root:"example.com",owner:"Platform",attested:true,addedAt:now,lastScan:now,spf:"v=spf1 -all",dmarc:"v=DMARC1; p=none",caa:[],ns:["a.iana-servers.net."],mx:[],sample:true,sourceNote:"SAMPLE data — add your domain and Scan live for real results."}],assets,snapshots:[{domain:"example.com",at:now,hosts:assets.map(a=>a.host)}],findings};
};

export default function App(){
  const [state,setState]=useState<State>(load);
  const [tab,setTab]=useState<"map"|"assets"|"findings"|"vault">("map");
  const [root,setRoot]=useState(""); const [owner,setOwner]=useState(""); const [attest,setAttest]=useState(false);
  const [busy,setBusy]=useState(""); const [msg,setMsg]=useState(""); const [filter,setFilter]=useState("all"); const [q,setQ]=useState("");
  const [importText,setImportText]=useState("");
  useEffect(()=>{localStorage.setItem(KEY,JSON.stringify(state))},[state]);
  const riskFindings=useMemo(()=>findingsForRisk(state.findings,state.domains),[state.findings,state.domains]);
  const risk=useMemo(()=>riskScore(riskFindings),[riskFindings]);
  const scannedCount=state.domains.filter(isScanned).length;
  const unscannedCount=state.domains.length-scannedCount;
  const hasSample=state.domains.some(d=>isSampleDomain(d,state.assets));
  const assets=state.assets.filter(a=>(filter==="all"||a.state===filter||a.status===filter)&&(a.host.includes(q.toLowerCase())||a.owner.toLowerCase().includes(q.toLowerCase())));

  function addDomain(){
    const r=normalizeDomain(root);
    if(!isValidDomain(r)){setMsg("Enter a valid root domain, e.g. yourcompany.com");return}
    if(!attest){setMsg("Tick the attestation: only scan domains you own or are authorized to monitor.");return}
    if(state.domains.some(d=>d.root===r)){setMsg(r+" is already on the map.");return}
    setState(s=>{const b=purgeSamples(s);return{...b,domains:[...b.domains,{root:r,owner,attested:true,addedAt:nowIso(),caa:[],ns:[],mx:[]}]}});
    setRoot("");setAttest(false);setMsg(r+" added"+(r.startsWith("www.")?` — note: this charts the www host itself, not the apex ${registrableDomain(r)}; add the apex separately to scan it`:"")+" — not scanned yet, so nothing is known about its SPF/DMARC/CAA/assets. Hit \u201cScan live now\u201d on its card (passive public sources only).");
  }

  async function scan(d:DomainInfo){
    if(!d.sample&&hasSampleState(state))setState(s=>purgeSamples(s));
    setBusy(d.root);setMsg(`Scanning ${d.root} passively — CT logs, DNS-over-HTTPS, RDAP. No port scan, no probing hosts.`);
    const at=nowIso(); const findings:Finding[]=[];
    const add=(kind:string,severity:Severity,title:string,detail:string,host?:string)=>findings.push({id:uid(),domain:d.root,host,kind,severity,title,detail,at});
    try{
      // CT discovery: Cert Spotter primary (CORS * verified), crt.sh fallback
      let issuances:any[]=[]; let source="Cert Spotter CT"; let ctNote="";
      try{
        // Cert Spotter pages at 100 issuances; google.com fills a page in ~1 week,
        // so a single page silently truncates big inventories (and breaks diffs).
        // Follow `after=<last id>` for up to 4 pages and label any cap hit.
        let after=""; const seen=new Set<string>();
        for(let page=0;page<4;page++){
          const r=await fetchT(`https://api.certspotter.com/v1/issuances?domain=${d.root}&include_subdomains=true&expand=dns_names&expand=issuer${after?`&after=${after}`:""}`,{},20000);
          if(r.status===429)throw new Error("Cert Spotter rate limit (429, free quota)");
          if(!r.ok)throw new Error("Cert Spotter "+r.status);
          const rows=await r.json();
          for(const row of rows){const k=String(row.id??JSON.stringify(row.dns_names)+row.not_before);if(!seen.has(k)){seen.add(k);issuances.push(row)}}
          if(rows.length<100){ctNote=`CT complete: ${issuances.length} issuances`;break}
          after=String(rows[rows.length-1].id||"");
          if(!after||page===3)ctNote=`CT capped: ${issuances.length} issuances over ${page+1} page(s) — very large domains may have older hosts beyond the cap, so diffs can show window churn`;
        }
      }catch(ctErr:any){
        source="crt.sh CT (fallback)";
        let r:Response;
        try{r=await fetchT(`https://crt.sh/?q=%25.${d.root}&output=json`,{},25000)}catch{throw new Error(`CT sources unavailable (${ctErr?.message||ctErr}; crt.sh timed out/unreachable) — try again later.`)}
        if(!r.ok)throw new Error(`CT sources unavailable (${ctErr?.message||ctErr}; crt.sh ${r.status}) — try again later.`);
        const rows=await r.json();
        issuances=rows.map((x:any)=>({dns_names:String(x.name_value||"").split("\n"),not_before:x.not_before,not_after:x.not_after,issuer:{name:x.issuer_name}}));
        ctNote=`CT via crt.sh fallback: ${issuances.length} issuances`;
      }
      const hosts=extractHosts(issuances,d.root);
      const hostNames=hosts.map(h=>h.host);
      const prevSnap=[...state.snapshots].reverse().find(s=>s.domain===d.root);
      const diff=prevSnap?diffHosts(prevSnap.hosts,hostNames):{added:[],removed:[],kept:hostNames};
      if(prevSnap) diff.added.forEach(h=>add("new-subdomain","info",`New subdomain — ${h}`,"Appeared in CT since last snapshot. Confirm it is yours and owned.",h));
      // DNS root records
      // Each root check settles independently: a failed lookup is "unknown",
      // never reported as a missing record.
      const settled=await Promise.allSettled([
        doh(d.root,"A"),doh(d.root,"AAAA"),doh(d.root,"MX"),doh(d.root,"TXT"),doh(d.root,"NS"),doh(d.root,"CAA"),doh("_dmarc."+d.root,"TXT"),doh("_mta-sts."+d.root,"TXT"),doh("_smtp._tls."+d.root,"TXT")
      ]);
      const labels=["A","AAAA","MX","TXT/SPF","NS","CAA","DMARC","MTA-STS","TLS-RPT"];
      const failedDns=labels.filter((_,i)=>settled[i].status==="rejected");
      const val=(i:number)=>settled[i].status==="fulfilled"?(settled[i] as PromiseFulfilledResult<any>).value:{status:-1,answers:[]};
      const [aRec,aaaa,mx,txt,ns,caa,dmarcTxt,mtaTxt,tlsTxt]=[0,1,2,3,4,5,6,7,8].map(val);
      const spf=parseSPF(datas(txt)); const dmarc=parseDMARC(datas(dmarcTxt));
      if(settled[3].status==="fulfilled"){
        if(!spf.present)add("spf","medium",`Missing SPF — ${d.root}`,spf.reason);
        else if(spf.weak)add("spf","medium",`Weak SPF — ${d.root}`,spf.reason+" Record: "+spf.record);
      }
      if(settled[6].status==="fulfilled"){
        if(!dmarc.present)add("dmarc","medium",`Missing DMARC — ${d.root}`,dmarc.reason+(dmarcTxt.status===3?" (_dmarc name does not exist — NXDOMAIN.)":""));
        else if(dmarc.weak)add("dmarc","low",`DMARC p=none — ${d.root}`,dmarc.reason);
      }
      if(settled[5].status==="fulfilled"&&!caa.answers.length)add("caa","low",`No CAA record — ${d.root}`,"Any CA may issue for this domain. CAA restricts issuers.");
      const mta=parseMtaSts(datas(mtaTxt)); const tlsRpt=datas(tlsTxt).map(cleanTxt).find((t:string)=>/^v=TLSRPTv1\b/i.test(t))||"";
      if(settled[7].status==="fulfilled"&&!mta.present&&datas(mx).length&&!isNullMx(datas(mx)))add("mta-sts","low",`No MTA-STS — ${d.root}`,"Mail domain without MTA-STS: inbound TLS can be downgraded. Publish _mta-sts TXT + policy file.");
      // DKIM: selector is not discoverable from DNS alone — probe common
      // selectors; none found = unknown, never a "missing DKIM" finding.
      let dkimNote="unknown (no common selector found — selector may differ)";
      for(const sel of DKIM_SELECTORS){
        try{const dk=await doh(`${sel}._domainkey.${d.root}`,"TXT");const parsed=parseDkim(datas(dk));
          if(parsed.present){dkimNote=`present (selector ${sel})`;break}}catch{dkimNote="unknown (DKIM probe failed)";break}
      }
      if(hostNames.some(h=>h.startsWith("*.")))add("wildcard","info",`Wildcard certificate seen — *.${d.root}`,"Wildcard certs widen blast radius if a key leaks.");
      // RDAP expiry
      let domainExpiry:string|undefined,registrar:string|undefined,rdapOk=true;
      try{
        const r=await fetchT(`https://rdap.org/domain/${d.root}`,{headers:{accept:'application/rdap+json'}},8000); if(!r.ok)throw new Error('RDAP '+r.status); const j=await r.json();
        domainExpiry=(j.events||[]).find((e:any)=>e.eventAction==="expiration")?.eventDate;
        registrar=(j.entities||[]).find((e:any)=>(e.roles||[]).includes("registrar"))?.vcardArray?.[1]?.find((x:any)=>x[0]==="fn")?.[3];
        const dd=daysUntil(domainExpiry); const sev=expirySeverity("domain",dd);
        if(sev&&dd!==null)add("domain-expiry",sev,`Domain expires in ${dd}d — ${d.root}`,`RDAP expiration ${fmt(domainExpiry)}. Renewal failure = total outage + takeover risk.`);
      }catch{rdapOk=false;/* expiry stays unknown, labelled below — never faked */}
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
      // Shodan InternetDB (passive, no key) per unique resolved IP, cap 20.
      const ipHosts=new Map<string,string>();
      for(const [host,chk] of checked)for(const ip of chk.a)if(isValidIpv4(ip)&&!ipHosts.has(ip))ipHosts.set(ip,host);
      const idb=new Map<string,ReturnType<typeof parseInternetDb>>();
      for(const [ip,host] of [...ipHosts.entries()].slice(0,20)){
        try{const r=await fetchT(`https://internetdb.shodan.io/${ip}`,{},10000);
          const parsed=parseInternetDb(r.status,r.ok?await r.json():null);idb.set(ip,parsed);
          findings.push(...internetDbFindings(host,ip,parsed,at,d.root));
        }catch{idb.set(ip,parseInternetDb(0,null))}
      }
      setState(s=>{
        const prevAssets=s.assets.filter(a=>a.domain===d.root&&!a.sample);
        const otherAssets=s.assets.filter(a=>a.domain!==d.root);
        const byHost=new Map(prevAssets.map(a=>[a.host,a]));
        const next:Asset[]=[];
        for(const h of hosts){
          const base=nextAssetState(byHost.get(h.host),true,at,h.host,d.root);
          const chk=checked.get(h.host);
          const ip=(chk?.a||[]).find(isValidIpv4);const db=ip?idb.get(ip):undefined;
          next.push({...base,firstSeen:byHost.get(h.host)?.firstSeen||h.first||at,a:chk?.a||base.a,cname:chk?.cname||"",certNotAfter:h.notAfter,issuer:h.issuer,ports:db?.state==="known"?db.ports:undefined,cves:db?.state==="known"?db.cves:undefined,internetDbAt:db?at:undefined,internetDb:db?db.detail:undefined});
          byHost.delete(h.host);
        }
        for(const [,old] of byHost){
          const gone=nextAssetState(old,false,at,old.host,d.root);
          next.push(gone);
          if(gone.state==="gone")findings.push({id:uid(),domain:d.root,host:old.host,kind:"disappeared",severity:"medium",title:`Disappeared — ${old.host}`,detail:"Missing from CT/DNS for 2 consecutive scans (grace applied). Confirm decommissioned, not hijacked or forgotten.",at});
          else findings.push({id:uid(),domain:d.root,host:old.host,kind:"missing-once",severity:"info",title:`Missing once — ${old.host}`,detail:"Single-observation label — one more miss before it is called gone.",at});
        }
        const domains=s.domains.map(x=>x.root===d.root?{...x,lastScan:at,domainExpiry,registrar,spf:spf.record,dmarc:dmarc.record,caa:datas(caa).map(cleanCaa),ns:datas(ns),mx:datas(mx),dnsFailed:failedDns,dkim:dkimNote,mtaSts:settled[7].status==="fulfilled"?(mta.present?`present (id ${mta.id||"?"})`:"missing"):"unknown (check failed)",tlsRpt:settled[8].status==="fulfilled"?(tlsRpt?"present":"missing"):"unknown (check failed)",sourceNote:`${source} + Cloudflare DoH + Shodan InternetDB (passive ports/CVE per IP; failure = unknown)${rdapOk?" + RDAP":" · RDAP lookup failed/timed out, domain expiry unknown (not faked)"} · ${ctNote} · ${hosts.length} hosts in CT${hosts.length>60?", DNS-checked first 60":""}${failedDns.length?` · DNS checks failed (unknown, not missing): ${failedDns.join(", ")}`:""} · A ${datas(aRec).join(", ")||"—"} AAAA ${datas(aaaa).length}`}:x);
        // replace this domain's findings, keep suppressed flags by kind+host
        const suppressed=new Set(s.findings.filter(f=>f.domain===d.root&&f.suppressed).map(f=>f.kind+"|"+(f.host||"")));
        findings.forEach(f=>{if(suppressed.has(f.kind+"|"+(f.host||"")))f.suppressed=true});
        return {domains,assets:[...otherAssets,...next],snapshots:[...s.snapshots,{domain:d.root,at,hosts:hostNames}],findings:[...s.findings.filter(f=>f.domain!==d.root),...findings]};
      });
      const high=findings.filter(f=>f.severity==="high").length;
      setMsg(`Scan done: ${hosts.length} hosts in CT, ${findings.length} findings (${high} high)${prevSnap?`, +${diff.added.length} new / −${diff.removed.length} removed vs last snapshot`:" — first snapshot saved, next scan diffs against it"}.`);
      if(high)notify("PerimeterMap: high findings",`${d.root}: ${high} high-severity finding(s).`);
    }catch(e:any){setMsg("Scan failed for "+d.root+": "+(e?.message||e)+" — nothing was faked and no partial results were saved; "+(d.lastScan?"previous scan data kept.":"this domain is still \u201cNot scanned yet\u201d, not \u201cmissing records\u201d."));}
    setBusy("");
  }

  const report=()=>{
    const lines=[`PerimeterMap report — ${new Date().toLocaleString()}`,"Passive public sources only (CT logs, DNS-over-HTTPS, RDAP). No port scanning or probing.","",`Risk score ${risk.score}/100 (${risk.formula})`,`High ${risk.counts.high} · Medium ${risk.counts.medium} · Low ${risk.counts.low} · Info ${risk.counts.info}`,""];
    state.domains.forEach(d=>{if(!isScanned(d)){lines.push(`## ${d.root} owner=${d.owner||"—"} — NOT SCANNED YET (SPF/DMARC/CAA/NS/MX/expiry/assets unknown, excluded from risk)`);return}lines.push(`## ${d.root} owner=${d.owner||"—"} lastScan=${d.lastScan} expiry=${d.domainExpiry||"unknown"}${isSampleDomain(d,state.assets)?" [SAMPLE]":""}`);lines.push(`SPF: ${d.spf||"missing"} | DMARC: ${d.dmarc||"missing"} | CAA: ${d.caa.join("; ")||"none"} | NS: ${d.ns.join(", ")||"none"} | MX: ${d.mx.join(", ")||"none"}`)});
    lines.push("","## Findings");state.findings.forEach(f=>lines.push(`[${f.severity.toUpperCase()}] ${f.title} — ${f.detail}${f.suppressed?" (suppressed)":""}`));
    lines.push("","## Assets");state.assets.forEach(a=>lines.push(`${a.host} ${a.state} owner=${a.owner||"—"} first=${fmt(a.firstSeen)} last=${fmt(a.lastSeen)} cname=${a.cname||"—"}`));
    download("perimetermap-report.txt",lines.join("\n"),"text/plain");
  };

  return <div className="wrap">
    <header>
      <div className="logo" aria-hidden>◎</div>
      <div className="grow"><h1>PERIMETERMAP</h1><p>What does the internet see of your company — forgotten subdomains, expiring certs, weak email DNS, new assets since last check?</p></div>
      <nav>
        {(["map","assets","findings","vault"] as const).map(t=><button key={t} className={tab===t?"on":""} onClick={()=>setTab(t)}>{t==="map"?"Map Room":t==="assets"?"Assets":t==="findings"?`Findings (${riskFindings.filter(f=>!f.suppressed).length})`:"Vault"}</button>)}
      </nav>
    </header>
    <div className="contour" aria-hidden/>
    <p className="honest"><b>Passive only.</b> Public CT logs + DNS-over-HTTPS + RDAP from this device. No port scanning, no exploitation, no probing your hosts. CT is historical — a host in CT may be long dead; first/last seen shown. Noise destroys trust: diff-first, 2-miss grace, every rule labelled and suppressible.</p>
    {msg&&<p className="msg" role="status">{msg}</p>}

    {tab==="map"&&<>
      <section className="stats">
        <div className="stat"><b>{scannedCount?risk.score:"—"}</b><span>risk /100</span><small>{scannedCount?risk.formula:"No domain scanned yet — risk is unknown, not zero."}{unscannedCount?` ${unscannedCount} unscanned domain(s) excluded.`:""}{hasSample?" SAMPLE data excluded from risk.":""}</small></div>
        <div className="stat high"><b>{scannedCount?risk.counts.high:"—"}</b><span>high</span><small>dangling · expired/≤7d cert · domain ≤30d</small></div>
        <div className="stat med"><b>{scannedCount?risk.counts.medium:"—"}</b><span>medium</span><small>cert ≤30d · missing SPF/DMARC · gone</small></div>
        <div className="stat"><b>{scannedCount?state.assets.filter(a=>a.state==="present").length:"—"}</b><span>assets present</span><small>{state.domains.length} domain(s) charted · {scannedCount} scanned · {unscannedCount} not scanned yet</small></div>
      </section>
      <section className="card">
        <h2>Chart a domain</h2>
        <div className="row">
          <input placeholder="yourcompany.com" value={root} onChange={e=>setRoot(e.target.value)} onKeyDown={e=>e.key==="Enter"&&addDomain()}/>
          <input placeholder="Owner (optional)" value={owner} onChange={e=>setOwner(e.target.value)}/>
          <button className="primary" onClick={addDomain}>Add domain</button>
          {!state.domains.length&&<button onClick={()=>setState(sampleState())}>Load SAMPLE map (demo data)</button>}
        </div>
        {!state.domains.length&&<p className="empty">No domains charted yet. Add a domain you own above, then run its first passive scan — until then SPF/DMARC/CAA/assets are <b>unknown</b>, never shown as “missing”. Or load the SAMPLE map to see the shape of the data (clearly labelled, not your real surface).</p>}
        <label className="attest"><input type="checkbox" checked={attest} onChange={e=>setAttest(e.target.checked)}/> I own this domain or am authorized to monitor it. Passive public-source checks only.</label>
      </section>
      {state.domains.map(d=>{
        const dAssets=state.assets.filter(a=>a.domain===d.root);
        const dFind=state.findings.filter(f=>f.domain===d.root&&!f.suppressed);
        const snaps=state.snapshots.filter(s=>s.domain===d.root);
        const lastDiff=snaps.length>=2?diffHosts(snaps[snaps.length-2].hosts,snaps[snaps.length-1].hosts):null;
        const scanned=isScanned(d); const sample=isSampleDomain(d,state.assets);
        const chip=(label:string,value:string,kind:string)=><span className={"chip "+kind} key={label}><b>{label}</b> {value}</span>;
        return <section className="card domain" key={d.root}>
          <div className="row between"><h2>📍 {d.root} {sample&&<span className="chip sample">SAMPLE</span>} {!scanned&&<span className="chip unscanned">{NOT_SCANNED}</span>}</h2><button className="primary" disabled={busy===d.root} onClick={()=>scan(d)}>{busy===d.root?"Scanning…":scanned?"Scan live again (passive)":"Scan live now (passive) →"}</button></div>
          <p className="meta">Owner <input className="mini" placeholder="owner" value={d.owner} onChange={e=>setState(s=>({...s,domains:s.domains.map(x=>x.root===d.root?{...x,owner:e.target.value}:x)}))}/> · {scanned?<>last scan {new Date(d.lastScan!).toLocaleString()} · domain expiry {d.domainExpiry?fmt(d.domainExpiry):"unknown (RDAP)"}{daysUntil(d.domainExpiry)!==null?` (${daysUntil(d.domainExpiry)}d)`:""} {d.registrar?`· ${d.registrar}`:""}</>:<>added {fmt(d.addedAt)} · never scanned</>}</p>
          {!scanned?<>
            <p className="notscanned"><b>{NOT_SCANNED}.</b> Nothing is known about this domain yet — SPF, DMARC, CAA, NS, MX, expiry and assets below are <b>unknown</b>, not missing or broken. It is excluded from the risk score and findings until its first scan completes.{dAssets.length?` ${dAssets.length} asset(s) were imported manually and are listed in Assets, but DNS has not been checked.`:""}</p>
            <div className="chips">{["SPF","DMARC","CAA","NS","MX","Expiry","Assets"].map(l=>chip(l,NOT_SCANNED,"unscanned"))}</div>
            <button className="primary cta" disabled={busy===d.root} onClick={()=>scan(d)}>{busy===d.root?"Scanning…":"Run first passive scan →"}</button>
          </>:<>
            <div className="chips">
              {chip("SPF",d.dnsFailed?.includes("TXT/SPF")?"unknown (check failed)":d.spf?"present":"missing",d.dnsFailed?.includes("TXT/SPF")?"unscanned":d.spf?"ok":"warn")}
              {chip("DMARC",d.dnsFailed?.includes("DMARC")?"unknown (check failed)":d.dmarc?"present":"missing",d.dnsFailed?.includes("DMARC")?"unscanned":d.dmarc?"ok":"warn")}
              {chip("CAA",d.dnsFailed?.includes("CAA")?"unknown (check failed)":d.caa.length?"present":"none",d.dnsFailed?.includes("CAA")?"unscanned":d.caa.length?"ok":"warn")}
              {chip("NS",d.ns.length?String(d.ns.length):"none",d.ns.length?"ok":"warn")}
              {chip("MX",isNullMx(d.mx)?"none (null MX)":d.mx.length?String(d.mx.length):"none","neutral")}
              {chip("Expiry",d.domainExpiry?fmt(d.domainExpiry):"unknown","neutral")}
              {chip("DKIM",d.dkim||"unknown",d.dkim?.startsWith("present")?"ok":"unscanned")}
              {chip("MTA-STS",d.mtaSts||"unknown",d.mtaSts?.startsWith("present")?"ok":d.mtaSts==="missing"?"warn":"unscanned")}
              {chip("Assets",String(dAssets.length),"neutral")}
            </div>
            <p className="meta mono">SPF {d.spf||"missing"}<br/>DMARC {d.dmarc||"missing"}<br/>CAA {d.caa.join(" · ")||"none"} · NS {d.ns.join(", ")||"none"} · MX {isNullMx(d.mx)?"none (null MX — accepts no mail)":d.mx.join(", ")||"none"}</p>
            {d.sourceNote&&<p className="meta">{d.sourceNote}</p>}
            <p className="meta">{dAssets.length} assets · {dFind.length} active findings · {snaps.length} snapshot(s){lastDiff?` · last diff +${lastDiff.added.length} new / −${lastDiff.removed.length} removed`:""}</p>
            <div className="pins">{dAssets.slice(0,40).map(a=><span key={a.host} className={"pin "+a.state} title={`${a.host} ${a.state}`}>📍{a.host.replace("."+d.root,"")||"@"}{a.sample?" (SAMPLE)":""}</span>)}{dAssets.length>40&&<span className="pin">+{dAssets.length-40} more in Assets</span>}</div>
          </>}
        </section>})}
      {!!riskFindings.length&&<section className="card"><h2>Top findings{hasSample?" (SAMPLE excluded)":""}</h2>{[...riskFindings].filter(f=>!f.suppressed).sort((a,b)=>({high:0,medium:1,low:2,info:3}[a.severity]-{high:0,medium:1,low:2,info:3}[b.severity])).slice(0,6).map(f=><p key={f.id}><span className={"sev "+f.severity}>{f.severity}</span> <b>{f.title}</b><br/><span className="meta">{f.detail}</span></p>)}<button onClick={()=>setTab("findings")}>All findings →</button></section>}
    </>}

    {tab==="assets"&&<section className="card">
      <h2>Asset map</h2>
      <div className="row"><input placeholder="Search host or owner" value={q} onChange={e=>setQ(e.target.value)}/>
      {["all","present","missing-once","gone","new","investigating","ignored"].map(f=><button key={f} className={filter===f?"on":""} onClick={()=>setFilter(f)}>{f}</button>)}</div>
      {!assets.length&&<p className="empty">{state.domains.length&&!scannedCount?"No assets known yet — your domain(s) have not been scanned, so the asset list is unknown, not empty-and-safe. Run a first passive scan from the Map Room.":state.assets.length?"No assets match this search/filter.":"No assets yet — chart a domain and run its first passive scan, load the SAMPLE map, or import CSV in Vault."}</p>}
      <div className="tablewrap"><table><thead><tr><th>Host</th><th>State</th><th>First → last seen</th><th>A / CNAME</th><th>Cert</th><th>Owner / status / notes</th></tr></thead>
      <tbody>{assets.map(a=><tr key={a.domain+a.host}>
        <td className="mono">{a.host}{a.sample?" SAMPLE":""}</td>
        <td><span className={"sev "+(a.state==="present"?"info":a.state==="gone"?"medium":"low")}>{a.state}</span>{a.misses?` ×${a.misses} miss`:""}</td>
        <td>{fmt(a.firstSeen)} → {fmt(a.lastSeen)}</td>
        <td className="mono">{a.a.join(", ")||"—"}{a.cname?<><br/>→ {a.cname}</>:""}{a.ports?<><br/>ports {a.ports.join(", ")||"none listed"}{a.cves?.length?` · ${a.cves.join(", ")}`:""}<br/><span className="meta">Shodan InternetDB · checked {a.internetDbAt?new Date(a.internetDbAt).toLocaleString():"—"}</span></>:a.internetDb?<><br/><span className="meta">{a.internetDb}</span></>:""}</td>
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
      {unscannedCount>0&&<p className="notscanned"><b>{unscannedCount} domain(s) not scanned yet</b> — their findings are unknown and excluded from the risk score. “No findings” below never means an unscanned domain is clean.</p>}
      {!riskFindings.length&&<p className="empty">{scannedCount?"No findings from scanned domain(s) — every checked rule passed, or findings are suppressed.":"No findings yet because nothing has been scanned. Run a first passive scan from the Map Room."}</p>}
      {[...riskFindings].sort((a,b)=>({high:0,medium:1,low:2,info:3}[a.severity]-{high:0,medium:1,low:2,info:3}[b.severity])).map(f=><div className={"finding "+(f.suppressed?"supp":"")} key={f.id}>
        <span className={"sev "+f.severity}>{f.severity}</span> <b>{f.title}</b> <span className="meta">{fmt(f.at)}</span>
        <p>{f.detail}</p>
        <button onClick={()=>setState(s=>({...s,findings:s.findings.map(x=>x.id===f.id?{...x,suppressed:!x.suppressed}:x)}))}>{f.suppressed?"Unsuppress":"Suppress"}</button>
      </div>)}
    </section>}

    {tab==="vault"&&<section className="card">
      <h2>Vault — import / export / report</h2>
      <div className="row">
        <button onClick={()=>download("perimetermap-assets.csv",assetsToCsv(state.assets),"text/csv")}>Export assets CSV</button>
        <button onClick={report}>Printable report (.txt)</button>
        <button onClick={()=>window.print()}>Print this view</button>
        <button onClick={()=>download("perimetermap-backup.json",JSON.stringify(makeBackup(state),null,2),"application/json")}>JSON backup</button>
        <label className="filebtn">Restore JSON<input type="file" accept=".json" hidden onChange={async e=>{const f=e.target.files?.[0];if(!f)return;try{const next=parseBackup(await f.text());if(!next)throw new Error("bad");setState(next);setMsg("Backup restored.")}catch{setMsg("That file is not a valid PerimeterMap backup.")}}}/></label>
      </div>
      <h3>Import assets CSV</h3>
      <p className="meta">Columns: host,domain,state,status,owner,first_seen,last_seen,a_records,cname,cert_not_after,issuer,notes. Preview count before applying; existing hosts updated, never duplicated.</p>
      <textarea rows={6} placeholder={"host,domain,owner\napi.yourcompany.com,yourcompany.com,API team"} value={importText} onChange={e=>setImportText(e.target.value)}/>
      <div className="row"><span className="meta">{importText?importAssets(importText,nowIso()).length+" valid row(s)":""}</span>
      <button className="primary" onClick={()=>{const rows=importAssets(importText,nowIso());if(!rows.length){setMsg("No valid asset rows found.");return}setState(s0=>{const s=purgeSamples(s0);const map=new Map(s.assets.map(a=>[a.domain+"|"+a.host,a]));rows.forEach(r=>map.set(r.domain+"|"+r.host,{...map.get(r.domain+"|"+r.host),...r}));const domains=[...s.domains];rows.forEach(r=>{if(!domains.some(d=>d.root===r.domain))domains.push({root:r.domain,owner:"",attested:true,addedAt:nowIso(),caa:[],ns:[],mx:[],sourceNote:"Imported via CSV"})});return {...s,assets:[...map.values()],domains}});setMsg(rows.length+" asset(s) imported.");setImportText("")}}>Import CSV</button></div>
      <h3>Snapshots</h3>
      {!state.snapshots.length&&<p className="empty">No snapshots yet — a snapshot is saved after each completed scan, and the next scan diffs against it.</p>}
      {state.snapshots.slice(-10).reverse().map((s,i)=><p className="meta" key={i}>{s.domain} · {new Date(s.at).toLocaleString()} · {s.hosts.length} hosts</p>)}
      <h3>Alerts</h3><p className="meta">High findings notify while the app is open (Android + web). No background monitoring in v1 — closed time is simply not observed.</p>
      <button className="danger" onClick={()=>{if(confirm("Clear all PerimeterMap data on this device?"))setState(empty)}}>Clear all data</button>
    </section>}
    <footer>PerimeterMap v{VERSION} · local-first, no login · passive public sources only · data stays on this device</footer>
  </div>;
}
