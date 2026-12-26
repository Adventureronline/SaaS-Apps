// Live MAC/OUI proof: Wireshark manuf registry (IEEE OUI), CORS *, no key.
// api.macvendors.com and api.maclookup.app were checked 2026-12-24 and send
// no Access-Control-Allow-Origin, so browsers block them in-app. Wireshark
// manuf sends ACAO:* and covers the full IEEE registry — comprehensive source.
// Audited 2026-12-26 with real-world-style inputs (below). Key findings:
//  - registry is updated daily (see last-modified) and HTTP-cached 4h, so the
//    app must NOT cache it forever in localStorage (it did; fixed).
//  - 18,682 of 59,220 entries are masked sub-blocks (/28, /36); a parser that
//    stores the full hex key misses every one of them (fixed in src/lib.ts).
const macs=[
 ['Apple laptop','3C:22:FB:8A:41:07'],['Dell laptop','F8:BC:12:4A:10:01'],
 ['Cisco network','00:00:0C:7F:22:10'],['VMware VM','00:50:56:C0:00:08'],
 ['Raspberry Pi','DC:A6:32:11:22:33'],['Microsoft Hyper-V','00:15:5D:0A:0B:0C'],
 ['Samsung phone','5C:3C:27:11:22:33'],['Intel Wi-Fi','8C:8D:28:11:22:33'],
 ['HP device','3C:D9:2B:11:22:33'],['Lenovo laptop (ODM prefix)','54:EE:75:11:22:33'],
 ['Ubiquiti switch/AP','24:5A:4C:11:22:33'],['Google device','3C:5A:B4:11:22:33'],
 ['Amazon device','FC:A1:83:11:22:33'],
 ['masked /36 block','00:1B:C5:00:02:33'],['masked /36 neighbour block','00:1B:C5:00:12:33'],
 ['randomized phone','DA:A6:32:11:22:33'],['multicast','01:00:5E:00:00:FB'],
 ['broadcast','FF:FF:FF:FF:FF:FF'],['unregistered prefix','00:99:88:11:22:33'],
 ['Cisco-dotted format','3c22.fb8a.4107'],['hyphen format','F8-BC-12-4A-10-01'],
 ['bare hex','005056C00008'],
];
const r=await fetch('https://www.wireshark.org/download/automated/data/manuf',{headers:{Origin:'https://localhost'}});
console.log('manuf HTTP',r.status,'ACAO',r.headers.get('access-control-allow-origin'),'bytes',r.headers.get('content-length'));
console.log('cache-control',r.headers.get('cache-control'),'last-modified',r.headers.get('last-modified'));
const text=await r.text();
let masked=0;const map=new Map();
for(const line of text.split('\n')){if(!line||line.startsWith('#'))continue;const p=line.split('\t').map(x=>x.trim()).filter(Boolean);if(p.length<2)continue;
 const mask=p[0].match(/\/(\d+)$/);if(mask)masked++;
 let hex=p[0].toUpperCase().replace(/\/\d+$/,'').replace(/[^0-9A-F]/g,'');
 if(mask)hex=hex.slice(0,Math.floor(+mask[1]/4));
 if(hex.length>=6)map.set(hex,p[p.length-1]);}
console.log('registry prefixes',map.size,'masked sub-block entries',masked);
const parseMac=i=>{if(/[^0-9A-Fa-f:.\-\s]/.test(i))return null;const h=i.toUpperCase().replace(/[^0-9A-F]/g,'');return(h.length===6||h.length===12)?h.padEnd(12,'0').match(/.{2}/g).join(':'):null};
for(const[label,input]of macs){const mac=parseMac(input);const first=parseInt(mac.slice(0,2),16);
 if(mac==='FF:FF:FF:FF:FF:FF'){console.log(label,mac,'-> broadcast, no manufacturer');continue}
 if(first&1){console.log(label,mac,'-> multicast group, no manufacturer');continue}
 if(first&2){console.log(label,mac,'-> locally administered/randomized, vendor lookup not applicable');continue}
 const hex=mac.replace(/:/g,'');let hit=null;for(const len of[9,7,6]){hit=map.get(hex.slice(0,len));if(hit)break}
 console.log(label,mac,'-> prefix registered to',hit||'NOT FOUND');}
