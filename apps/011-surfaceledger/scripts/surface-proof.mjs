// Live passive-source proof: Cert Spotter CT + Cloudflare DoH + RDAP. No probing.
const get=async(url,headers={})=>{const r=await fetch(url,{headers});console.log(url,r.status,'ACAO',r.headers.get('access-control-allow-origin'));return r};
for(const root of ['example.com','github.com']){
  const r=await get(`https://api.certspotter.com/v1/issuances?domain=${root}&include_subdomains=true&expand=dns_names&expand=issuer`);
  const iss=await r.json();const hosts=new Set();
  iss.forEach(i=>(i.dns_names||[]).forEach(n=>{if(n===root||n.endsWith('.'+root))hosts.add(n)}));
  console.log(root,'issuances',iss.length,'unique hosts',hosts.size,'sample',[...hosts].sort().slice(0,8));
  for(const [name,type] of [[root,'A'],[root,'MX'],[root,'TXT'],['_dmarc.'+root,'TXT'],[root,'CAA'],[root,'NS']]){
    const d=await (await get(`https://cloudflare-dns.com/dns-query?name=${name}&type=${type}`,{accept:'application/dns-json'})).json();
    console.log(' ',name,type,'status',d.Status,(d.Answer||[]).slice(0,3).map(a=>a.data));
  }
  try{const rr=await get(`https://rdap.org/domain/${root}`,{accept:'application/rdap+json'});const rd=await rr.json();console.log(' RDAP expiry',(rd.events||[]).find(e=>e.eventAction==='expiration')?.eventDate)}catch(e){console.log(' RDAP failed',String(e))}
}
try{const r=await fetch('https://crt.sh/?q=%25.github.com&output=json');console.log('crt.sh fallback check',r.status,'ACAO',r.headers.get('access-control-allow-origin'))}catch(e){console.log('crt.sh error',String(e))}
