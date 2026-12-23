// Proof that RenewWatch's live-probe endpoints return real data (same calls src/live.ts makes).
async function j(u){for(let i=0;i<3;i++){try{const r=await fetch(u,{signal:AbortSignal.timeout(20000)});if(!r.ok)throw new Error('HTTP '+r.status);return await r.json()}catch(e){if(i===2)throw e;await new Promise(s=>setTimeout(s,800))}}}
const boot=await j('https://data.iana.org/rdap/dns.json');
for(const host of ['example.com','google.com']){
  const tld=host.split('.').pop();
  const base=boot.services.find(([t])=>t.includes(tld))[1][0];
  const rdap=await j(`${base}domain/${host}`);
  const exp=rdap.events.find(e=>/expir/i.test(e.eventAction));
  const ct=await j(`https://api.certspotter.com/v1/issuances?domain=${host}&include_subdomains=false&expand=dns_names&expand=issuer&expand=not_before&expand=not_after`);
  const exact=ct.filter(c=>c.dns_names?.includes(host)&&!c.revoked).sort((a,b)=>a.not_after.localeCompare(b.not_after)).at(-1);
  console.log(`${host}: domain expires ${exp.eventDate.slice(0,10)} (RDAP ${base}) | latest CT cert expires ${exact.not_after.slice(0,10)}, issuer ${exact.issuer.friendly_name||exact.issuer.name}, issued ${exact.not_before.slice(0,10)}`);
}
