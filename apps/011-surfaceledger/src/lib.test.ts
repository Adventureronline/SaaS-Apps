import {describe,it,expect} from "vitest";
import {normalizeDomain,isValidDomain,parseSPF,parseDMARC,danglingRisk,diffHosts,nextAssetState,expirySeverity,riskScore,extractHosts,assetsToCsv,importAssets,type Asset} from "./lib";
describe("domain",()=>{it("normalizes and validates",()=>{expect(normalizeDomain("https://www.Example.COM/path")).toBe("example.com");expect(isValidDomain("example.com")).toBe(true);expect(isValidDomain("not a domain")).toBe(false);expect(isValidDomain("-bad.com")).toBe(false)})});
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
import {isScanned,isSampleDomain,findingsForRisk,NOT_SCANNED,type DomainInfo} from "./lib";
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
import {isNullMx,cleanCaa} from "./lib";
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
