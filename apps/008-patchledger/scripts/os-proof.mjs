// Live proof: endoflife.date OS lifecycle lookup (same source the app uses).
const checks = [
  ['windows', ['11-25h2-w', '11-24h2-w', '10-22h2']],
  ['macos', ['26', '15', '14', '13']],
  ['ubuntu', ['26.04', '24.04', '22.04', '20.04']],
  ['android', ['16', '14', '13']],
  ['ios', ['26', '18', '17']],
];
console.log('checked', new Date().toISOString());
for (const [product, want] of checks) {
  const r = await fetch(`https://endoflife.date/api/${product}.json`, { headers: { Origin: 'https://localhost' } });
  console.log(product, 'HTTP', r.status, 'ACAO', r.headers.get('access-control-allow-origin'));
  const cycles = await r.json();
  for (const w of want) {
    const c = cycles.find(x => String(x.cycle) === w);
    console.log(' ', w, c ? `latest=${c.latest ?? '-'} eol=${c.eol} support=${c.support ?? '-'} lts=${!!c.lts}` : 'NOT FOUND');
  }
}
