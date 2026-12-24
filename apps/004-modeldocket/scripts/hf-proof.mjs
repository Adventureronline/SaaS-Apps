// Live Hugging Face proof: public API, no key/token. Run: node scripts/hf-proof.mjs
const ids = ['sentence-transformers/all-MiniLM-L6-v2', 'openai-community/gpt2', 'facebook/bart-large-cnn'];
console.log(`ModelDocket live HF proof — ${new Date().toISOString()}`);
for (const id of ids) {
  const res = await fetch(`https://huggingface.co/api/models/${id}`, { headers: { Origin: 'https://localhost' } });
  const d = await res.json();
  console.log(`\n${id}  HTTP ${res.status}  ACAO=${res.headers.get('access-control-allow-origin')}`);
  console.log(`  licence=${d.cardData?.license ?? (d.tags||[]).find(t=>t.startsWith('license:'))?.slice(8) ?? 'unknown'} downloads=${d.downloads} likes=${d.likes}`);
  console.log(`  pipeline=${d.pipeline_tag} library=${d.library_name} lastModified=${d.lastModified} gated=${d.gated}`);
}
for (const id of ['meta-llama/Llama-3.1-8B', 'nope/not-a-real-model-xyz']) {
  const res = await fetch(`https://huggingface.co/api/models/${id}`);
  console.log(`\n${id}  HTTP ${res.status} (gated/missing handled honestly in-app)`);
}
