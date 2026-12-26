// Live proof: the same endoflife.date calls + cycle matching the app makes,
// run against current real versions and honest-unknown inputs.
// Run: node scripts/eol-proof.mjs
const clean = v => (v.match(/(\d+(?:\.\d+){0,3})/) ?? [])[1] ?? v;
function matchCycle(cycles, version) {
  const parts = clean(version).split('.');
  for (let n = parts.length; n >= 1; n--) {
    const hit = cycles.find(c => String(c.cycle) === parts.slice(0, n).join('.'));
    if (hit) return hit;
  }
  return null;
}
const cases = [
  ['nodejs', '24.11.0'], ['nodejs', '22.11.0'], ['nodejs', '20.19.0'], ['nodejs', '99.0.0'],
  ['python', '3.14.2'], ['python', '3.13.9'], ['python', '3.11.9'], ['python', '2.7.18'],
  ['react', '19.2.0'], ['react', '18.3.1'], ['nextjs', '16.0.0'], ['angular', '20.3.0'],
  ['vue', '3.5.24'], ['express', '5.1.0'], ['django', '5.2.7'], ['django', '4.2.7'],
  ['postgresql', '17.6'], ['postgresql', '15.8'], ['mysql', '8.4.6'], ['mongodb', '8.0.12'],
  ['redis', '8.2.2'], ['php', '8.4.13'], ['go', '1.25.3'], ['dotnet', '9.0.10'],
  ['kubernetes', '1.34.1'], ['ubuntu', '24.04.3'],
  // No upstream product (HTTP 404 verified): app must say unknown, never invent.
  ['typescript', '5.9.3'], ['vite', '7.2.0'], ['flask', '3.1.2'], ['java', '21.0.8'],
];
const cache = new Map();
for (const [slug, version] of cases) {
  if (!cache.has(slug)) {
    const res = await fetch(`https://endoflife.date/api/${slug}.json`, { headers: { Accept: 'application/json' } });
    console.log(`# ${slug}: HTTP ${res.status}, access-control-allow-origin=${res.headers.get('access-control-allow-origin')}`);
    cache.set(slug, res.ok ? await res.json() : null);
  }
  const cycles = cache.get(slug);
  if (!cycles) { console.log(`${slug} ${version} -> no upstream product (honest unknown)`); continue; }
  const c = matchCycle(cycles, version);
  console.log(c
    ? `${slug} ${version} -> cycle ${c.cycle}, latest ${c.latest ?? '-'}, EOL ${JSON.stringify(c.eol)}`
    : `${slug} ${version} -> no matching cycle (honest unknown)`);
}
console.log('checked at', new Date().toISOString());
