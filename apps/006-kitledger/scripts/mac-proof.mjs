// Live MAC/OUI proof: Wireshark manuf registry (IEEE OUI), CORS *, no key.
// api.macvendors.com and api.maclookup.app were checked 2026-12-24 and send
// no Access-Control-Allow-Origin, so browsers block them in-app. Wireshark
// manuf sends ACAO:* and covers the full IEEE registry — comprehensive source.
const macs=['3C:22:FB:00:00:01','F8:BC:12:00:00:01','00:00:0C:00:00:01','00:50:56:00:00:01','DC:A6:32:00:00:01','DA:A6:32:00:00:01'];
const r=await fetch('https://www.wireshark.org/download/automated/data/manuf',{headers:{Origin:'https://localhost'}});
console.log('manuf HTTP',r.status,'ACAO',r.headers.get('access-control-allow-origin'),'bytes',r.headers.get('content-length'));
const text=await r.text();
const map=new Map();
for(const line of text.split('\n')){if(!line||line.startsWith('#'))continue;const p=line.split('\t').map(x=>x.trim()).filter(Boolean);if(p.length<2)continue;const hex=p[0].toUpperCase().replace(/\/\d+$/,'').replace(/[^0-9A-F]/g,'');if(hex.length>=6)map.set(hex,p[p.length-1])}
console.log('registry prefixes',map.size);
for(const mac of macs){
 const first=parseInt(mac.slice(0,2),16);
 if(first&2){console.log(mac,'-> locally administered/randomized, vendor lookup not applicable');continue}
 const hex=mac.replace(/:/g,'');let hit=null;
 for(const len of[9,7,6]){hit=map.get(hex.slice(0,len));if(hit)break}
 console.log(mac,'-> prefix registered to',hit||'NOT FOUND');
}
