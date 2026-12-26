// Live replay proof: POST exact payload to httpbin echo + known-status endpoints.
for (const [name,url] of [["post","https://httpbin.org/post"],["500","https://httpbin.org/status/500"],["429","https://httpbin.org/status/429"]]) {
  const t=Date.now();
  const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:"evt_test",type:"payment.succeeded"})});
  const txt=await r.text();
  console.log(name,r.status,(Date.now()-t)+"ms","ACAO",r.headers.get("access-control-allow-origin"),txt.slice(0,160).replace(/\n/g," "));
}
