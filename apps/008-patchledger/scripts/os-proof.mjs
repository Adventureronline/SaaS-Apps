// Live proof: endoflife.date OS lifecycle lookup (same source the app uses).
// Audited 2026-12-26 with the then-current real OS versions. Re-run:
//   node scripts/os-proof.mjs > docs/live-os-proof.txt
const checks = [
  ['windows', ['11-26h2-w', '11-26h1-w', '11-25h2-w', '11-24h2-w', '11-24h2-e', '11-24h2-e-lts', '11-23h2-w', '10-22h2']],
  ['windows-server', ['2025', '2022', '2019', '2016']],
  ['macos', ['27', '26', '15', '14', '13', '10.15']],
  ['ubuntu', ['26.10', '26.04', '24.04', '22.04', '20.04']],
  ['android', ['17', '16', '15', '14', '13']],
  ['ios', ['27', '26', '18', '17']],
  ['ipados', ['27', '26', '18', '17']],
  ['debian', ['13', '12', '11']],
];
console.log('checked', new Date().toISOString());
for (const [product, want] of checks) {
  const r = await fetch(`https://endoflife.date/api/${product}.json`, { headers: { Origin: 'https://localhost' } });
  console.log(product, 'HTTP', r.status, 'ACAO', r.headers.get('access-control-allow-origin'));
  const cycles = await r.json();
  for (const w of want) {
    const c = cycles.find(x => String(x.cycle) === w);
    console.log(' ', w, c ? `latest=${c.latest ?? '-'} eol=${c.eol} support=${c.support ?? '-'} lts=${!!c.lts} release=${c.releaseDate ?? '-'}` : 'NOT FOUND');
  }
}
