import {describe,it,expect} from "vitest";
import {normalizeDomain, isValidDomain, parseSPF, parseDMARC, danglingRisk, diffHosts, nextAssetState, expirySeverity, riskScore, extractHosts, assetsToCsv, importAssets, type Asset, isScanned, isSampleDomain, findingsForRisk, NOT_SCANNED, type DomainInfo, isNullMx, cleanCaa, registrableDomain, purgeSamples, parseInternetDb, internetDbFindings, isValidIpv4, parseDkim, parseMtaSts, makeBackup, parseBackup} from "./lib";
describe("domain",()=>{it("normalizes and validates",()=>{expect(normalizeDomain("https://www.Example.COM/path")).toBe("www.example.com");expect(isValidDomain("example.com")).toBe(true);expect(isValidDomain("not a domain")).toBe(false);expect(isValidDomain("-bad.com")).toBe(false)})});
describe("email DNS",()=>{
  it("SPF weak/missing/strong",()=>{expect(parseSPF([]).present).toBe(false);expect(parseSPF(['"v=spf1 +all"']).weak).toBe(true);expect(parseSPF(['"v=spf1 include:_spf.google.com ~all"']).weak).toBe(false)});
  it("DMARC p none weak, reject strong",()=>{expect(parseDMARC([]).present).toBe(false);expect(parseDMARC(['"v=DMARC1; p=none"']).weak).toBe(true);const d=parseDMARC(['"v=DMARC1;p=reject;sp=reject"']);expect(d.weak).toBe(false);expect(d.p).toBe("reject")});
});
describe("dangling",()=>{
  it("confirmed NXDOMAIN high, no-address medium, resolves low, unknown suffix none",()=>{
    expect(danglingRisk("x.github.io.",3,false).risk).toBe("high");
    expect(danglingRisk("x.github.io.",0,false).risk).toBe("medium");
    expect(danglingRisk("x.github.io.",0,true).risk).toBe("low");
    expect(danglingRisk("x.example.net.",3,false).risk).toBe("none");
  });
});
describe("diff + grace",()=>{
  it("diff added/removed",()=>{expect(diffHosts(["a.com","b.com"],["b.com","c.com"])).toEqual({added:["c.com"],removed:["a.com"],kept:["b.com"]})});
  it("2 misses before gone",()=>{
    const a=nextAssetState(undefined,true,"2026-01-01","api.example.com","example.com");
    const m1=nextAssetState(a,false,"2026-01-02","api.example.com","example.com");
    expect(m1.state).toBe("missing-once");
    expect(nextAssetState(m1,false,"2026-01-03","api.example.com","example.com").state).toBe("gone");
    expect(nextAssetState(m1,true,"2026-01-03","api.example.com","example.com").misses).toBe(0);
  });
});
describe("severity + risk",()=>{
  it("expiry tiers",()=>{expect(expirySeverity("cert",-1)).toBe("high");expect(expirySeverity("cert",7)).toBe("high");expect(expirySeverity("cert",30)).toBe("medium");expect(expirySeverity("cert",31)).toBeNull();expect(expirySeverity("domain",30)).toBe("high");expect(expirySeverity("domain",60)).toBe("medium")});
  it("transparent score, suppressed excluded",()=>{
    const f=(severity:any,suppressed=false)=>({id:"1",domain:"example.com",kind:"x",severity,title:"t",detail:"d",at:"2026-01-01",suppressed});
    expect(riskScore([f("high"),f("medium"),f("low"),f("info"),f("high",true)]).score).toBe(39);
  });
});
describe("CT extract",()=>{
  it("hosts, wildcard, first/last, latest cert",()=>{
    const hosts=extractHosts([
      {dns_names:["www.example.com","*.example.com","other.com"],not_before:"2025-01-01",not_after:"2026-01-01",issuer:{name:"CA1"}},
      {dns_names:["www.example.com"],not_before:"2026-01-01",not_after:"2027-01-01",issuer:{name:"CA2"}},
    ],"example.com");
    expect(hosts.map(h=>h.host)).toEqual(["*.example.com","www.example.com"]);
    expect(hosts[1].first).toBe("2025-01-01");expect(hosts[1].notAfter).toBe("2027-01-01");expect(hosts[0].wildcard).toBe(true);
  });
});
describe("CSV",()=>{
  it("roundtrip + formula guard",()=>{
    const a:Asset={host:"api.example.com",domain:"example.com",firstSeen:"2026-01-01",lastSeen:"2026-01-02",misses:0,state:"present",owner:"=cmd",status:"known",notes:"a,b",a:["1.2.3.4"],cname:""};
    const csv=assetsToCsv([a]);expect(csv).toContain("'=cmd");
    const back=importAssets(csv,"2026-01-03");expect(back[0].host).toBe("api.example.com");expect(back[0].notes).toBe("a,b");
    expect(importAssets("host\nnot a domain","2026-01-03")).toEqual([]);
  });
});
describe("not-scanned state",()=>{
  const base:DomainInfo={root:"example.com",owner:"",attested:true,addedAt:"2026-01-01",caa:[],ns:[],mx:[]};
  it("unscanned until a scan completes",()=>{
    expect(isScanned(base)).toBe(false);
    expect(isScanned({...base,lastScan:"2026-01-02"})).toBe(true);
    expect(NOT_SCANNED).toBe("Not scanned yet");
  });
  it("risk excludes findings from unscanned domains",()=>{
    const f=(domain:string)=>({id:domain,domain,kind:"spf",severity:"medium" as const,title:"t",detail:"d",at:"2026-01-01"});
    const domains=[base,{...base,root:"scanned.com",lastScan:"2026-01-02"}];
    expect(findingsForRisk([f("example.com"),f("scanned.com")],domains).map(x=>x.domain)).toEqual(["scanned.com"]);
    expect(riskScore(findingsForRisk([f("example.com")],domains)).score).toBe(0);
  });
  it("sample domains are labelled",()=>{
    expect(isSampleDomain({...base,sourceNote:"SAMPLE data"})).toBe(true);
    expect(isSampleDomain(base)).toBe(false);
  });
});
describe("live-source accuracy",()=>{
  it("null MX is no-mail, not a mail server",()=>{
    expect(isNullMx(["0 ."])).toBe(true);
    expect(isNullMx(["10 smtp.google.com."])).toBe(false);
    expect(isNullMx([])).toBe(false);
  });
  it("multiple SPF/DMARC records are invalid, split-string SPF joins",()=>{
    expect(parseSPF(['"v=spf1 -all"','"v=spf1 ~all"']).weak).toBe(true);
    expect(parseSPF(['"v=spf1 include:servers." "mcsv.net ~all"']).record).toContain("servers.mcsv.net");
    expect(parseDMARC(['"v=DMARC1; p=reject"','"v=DMARC1; p=none"']).weak).toBe(true);
  });
  it("CAA display strips quotes",()=>{
    expect(cleanCaa('0 issue "letsencrypt.org"')).toBe("0 issue letsencrypt.org");
  });
});

describe("advance v0.3.0",()=>{
 it("registrable domain handles co.uk/co.in/cloud suffixes",()=>{
  expect(registrableDomain("api.shop.example.co.uk")).toBe("example.co.uk");
  expect(registrableDomain("a.b.example.co.in")).toBe("example.co.in");
  expect(registrableDomain("api.example.com")).toBe("example.com");
  expect(registrableDomain("myapp.github.io")).toBe("myapp.github.io");
  const rows=importAssets("host\napi.example.co.uk","2026-01-03");expect(rows[0].domain).toBe("example.co.uk")});
 it("internetdb failure is unknown, never clean; inverse known",()=>{
  expect(parseInternetDb(404,null).state).toBe("unknown");
  expect(parseInternetDb(429,null).state).toBe("unknown");
  expect(parseInternetDb(0,null).detail).toContain("unknown");
  const ok=parseInternetDb(200,{ports:[443,3389],vulns:["CVE-2024-1234","junk"],hostnames:["x"]});
  expect(ok.state).toBe("known");expect(ok.cves).toEqual(["CVE-2024-1234"]);
  const f=internetDbFindings("h.example.com","1.2.3.4",ok,"2027-01-01","example.com");
  expect(f.some(x=>x.severity==="high")).toBe(true);expect(f.some(x=>x.title.includes("3389"))).toBe(true);
  expect(internetDbFindings("h","1.2.3.4",parseInternetDb(404,null),"t","example.com")).toEqual([])});
 it("ip validation rejects non-canonical",()=>{
  expect(isValidIpv4("8.8.8.8")).toBe(true);expect(isValidIpv4("999.1.1.1")).toBe(false);
  expect(isValidIpv4("01.2.3.4")).toBe(false);expect(isValidIpv4("example.com")).toBe(false)});
 it("dkim/mta-sts parse; absence handled by caller as unknown/missing",()=>{
  expect(parseDkim(['"v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQ"']).present).toBe(true);
  expect(parseDkim(["v=spf1 -all"]).present).toBe(false);
  expect(parseMtaSts(['"v=STSv1; id=20270101"'])).toEqual({present:true,id:"20270101"});
  expect(parseMtaSts([]).present).toBe(false)});
 it("sample purge + excluded from risk",()=>{
  const st={domains:[{root:"example.com",owner:"",attested:true,addedAt:"",lastScan:"2027-01-01",caa:[],ns:[],mx:[],sample:true,sourceNote:"SAMPLE x"},
    {root:"real.com",owner:"",attested:true,addedAt:"",lastScan:"2027-01-01",caa:[],ns:[],mx:[]}],
   assets:[{host:"www.example.com",domain:"example.com",firstSeen:"",lastSeen:"",misses:0,state:"present" as const,owner:"",status:"known" as const,notes:"",a:[],cname:"",sample:true}],
   snapshots:[{domain:"example.com",at:"",hosts:[]}],
   findings:[{id:"1",domain:"example.com",kind:"dangling",severity:"high" as const,title:"s",detail:"",at:"",sample:true},
    {id:"2",domain:"real.com",kind:"spf",severity:"medium" as const,title:"r",detail:"",at:""}]};
  expect(findingsForRisk(st.findings,st.domains).map(f=>f.id)).toEqual(["2"]);
  const out=purgeSamples(st);expect(out.domains.map(d=>d.root)).toEqual(["real.com"]);
  expect(out.assets).toHaveLength(0);expect(out.findings.map(f=>f.id)).toEqual(["2"])});
 it("backup round-trip dedupe junk",()=>{
  const st={domains:[{root:"real.com",owner:"",attested:true,addedAt:"",caa:[],ns:[],mx:[]}],
   assets:[{host:"api.real.com",domain:"real.com",firstSeen:"",lastSeen:"",misses:0,state:"present" as const,owner:"",status:"known" as const,notes:"",a:[],cname:""}],
   snapshots:[],findings:[]};
  const back=parseBackup(JSON.stringify(makeBackup(st)));expect(back!.assets).toHaveLength(1);
  expect(parseBackup("junk")).toBeNull();expect(parseBackup('{"x":1}')).toBeNull()});
 it("csv export labels sample + ports",()=>{
  const csv=assetsToCsv([{host:"a.example.com",domain:"example.com",firstSeen:"",lastSeen:"",misses:0,state:"present",owner:"",status:"known",notes:"",a:["1.2.3.4"],cname:"",sample:true,ports:[443],cves:["CVE-2024-1"]}]);
  expect(csv).toContain("SAMPLE");expect(csv).toContain("CVE-2024-1")});
});
