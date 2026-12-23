// Live proof: same endoflife.date calls the app makes. Run: node scripts/eol-proof.mjs
for (const product of ['nodejs', 'python', 'react']) {
  const res = await fetch(`https://endoflife.date/api/${product}.json`, { headers: { Accept: 'application/json' } });
  console.log(`${product}: HTTP ${res.status}, access-control-allow-origin=${res.headers.get('access-control-allow-origin')}`);
  const cycles = await res.json();
  for (const c of cycles.slice(0, 4)) {
    console.log(`  cycle ${c.cycle}: released ${c.releaseDate}, latest ${c.latest}, EOL ${c.eol}`);
  }
}
console.log('checked at', new Date().toISOString());
