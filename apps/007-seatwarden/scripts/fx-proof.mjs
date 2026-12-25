// Live FX proof: Frankfurter (ECB reference rates), no key. Run: node scripts/fx-proof.mjs
for (const base of ['USD','EUR','GBP','INR']) {
  const url = `https://api.frankfurter.dev/v1/latest?base=${base}&symbols=INR,USD,EUR,GBP`;
  const r = await fetch(url, { headers: { Origin: 'https://localhost' } });
  console.log(base, 'HTTP', r.status, 'ACAO', r.headers.get('access-control-allow-origin'), await r.text());
}
