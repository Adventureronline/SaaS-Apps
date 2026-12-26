// Live FX proof: Frankfurter v2 (primary) + v1 fallback shape, no key.
// Real seat amounts converted with the app's exact formula
// (integer minor units: round(minor / rate[from] * rate[home])).
// Run: node scripts/fx-proof.mjs
const r2 = await fetch('https://api.frankfurter.dev/v2/rates?base=USD&quotes=INR,EUR,GBP',
  { headers: { Origin: 'https://localhost' } });
const rows = await r2.json();
console.log('v2 HTTP', r2.status, 'ACAO', r2.headers.get('access-control-allow-origin'), JSON.stringify(rows));
const rates = Object.fromEntries(rows.map(r => [r.quote, r.rate]));
const conv = (minor, from, home) => Math.round(minor / (from === 'USD' ? 1 : rates[from]) * (home === 'USD' ? 1 : rates[home]));
for (const [label, minor, from, home] of [
  ['$15.00 Slack seat -> INR', 1500, 'USD', 'INR'],
  ['EUR 6.50 Teams seat -> INR', 650, 'EUR', 'INR'],
  ['GBP 11.99 Zoom seat -> INR', 1199, 'GBP', 'INR'],
  ['INR 650 Notion seat -> USD', 65000, 'INR', 'USD'],
  ['$180.00 Figma annual seat -> EUR', 18000, 'USD', 'EUR']])
  console.log(label, '=', (conv(minor, from, home) / 100).toFixed(2), home);
const r1 = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR,EUR,GBP',
  { headers: { Origin: 'https://localhost' } });
console.log('v1 fallback HTTP', r1.status, 'deprecation', r1.headers.get('deprecation'),
  'successor', r1.headers.get('link'), await r1.text());
