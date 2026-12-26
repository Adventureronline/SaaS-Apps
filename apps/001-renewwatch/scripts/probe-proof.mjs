// Proof that RenewWatch's live-probe endpoints return real, current data.
// Mirrors src/live.ts: RDAP via IANA bootstrap (registrable domain, incl.
// two-level suffixes), Cert Spotter CT logs fully paginated (100/page —
// page 1 alone is stale for busy domains), exact + wildcard coverage.
// Usage: node scripts/probe-proof.mjs [host ...]
async function j(u){for(let i=0;i<3;i++){try{const r=await fetch(u,{signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error('HTTP '+r.status);return await r.json()}catch(e){if(i===2||/HTTP (403|404|429)/.test(e.message))throw e;await new Promise(s=>setTimeout(s,800))}}}
const TWO=new Set(['co.uk','org.uk','ac.uk','gov.uk','co.in','com.in','co.nz','com.au','com.br','com.sg','co.jp','co.kr']);
const registrable=h=>{const p=h.split('.');return p.length<=2?h:(TWO.has(p.slice(-2).join('.'))?p.slice(-3).join('.'):p.slice(-2).join('.'))};
async function issuances(domain){const all=[];let after=null;
  for(let page=0;page<12;page++){const u=`https://api.certspotter.com/v1/issuances?domain=${domain}&include_subdomains=false&expand=dns_names&expand=issuer&expand=not_before&expand=not_after`+(after?`&after=${after}`:'');
    const batch=await j(u); if(!batch.length)break; all.push(...batch); if(batch.length<100)break; after=batch.at(-1).id;}
  return all;}
function pick(certs,host){const parent=host.split('.').slice(1).join('.');
  const cov=c=>(c.dns_names||[]).includes(host)?'exact':(parent&&(c.dns_names||[]).includes('*.'+parent)?'wildcard *.'+parent:null);
  return certs.map(c=>({c,cov:cov(c)})).filter(x=>x.cov&&!x.c.revoked&&x.c.not_before<=new Date().toISOString())
    .sort((a,b)=>a.c.not_after.localeCompare(b.c.not_after)).at(-1);}
const boot=await j('https://data.iana.org/rdap/dns.json');
for(const host of (process.argv.slice(2).length?process.argv.slice(2):['google.com','youtube.com','ganibook.com','en.wikipedia.org','this-domain-does-not-exist-xyz123.com'])){
  const reg=registrable(host); let domain;
  try{const base=boot.services.find(([t])=>t.includes(reg.split('.').pop()))[1][0];
    const rdap=await j(`${base}domain/${reg}`);
    domain=`domain expires ${rdap.events.find(e=>/expir/i.test(e.eventAction)).eventDate.slice(0,10)} (RDAP ${base})`;
  }catch(e){domain=`domain UNKNOWN (${e.message})`;}
  let cert;
  try{let p=pick(await issuances(host),host);
    if(!p&&host!==reg)p=pick(await issuances(host.split('.').slice(1).join('.')),host);
    cert=p?`latest-expiring valid CT cert expires ${p.c.not_after.slice(0,10)}, issuer ${p.c.issuer.friendly_name||p.c.issuer.name}, issued ${p.c.not_before.slice(0,10)}, coverage ${p.cov}`
          :'cert UNKNOWN (no currently-valid logged cert covers it)';
  }catch(e){cert=`cert UNKNOWN (${e.message})`;}
  console.log(`${host}: ${domain} | ${cert}`);
}
