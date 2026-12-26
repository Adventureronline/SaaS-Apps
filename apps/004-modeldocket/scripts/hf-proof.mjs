// Live Hugging Face coverage proof: public API, no key/token.
// Run: node scripts/hf-proof.mjs  (downloads = trailing 30 days, per Hub API)
const ids = [
  // popular / ordinary models a user actually tries
  'sentence-transformers/all-MiniLM-L6-v2', 'openai/whisper-large-v3',
  'Qwen/Qwen3-8B', 'Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-R1',
  'microsoft/phi-4', 'mistralai/Mistral-7B-Instruct-v0.3',
  'BAAI/bge-large-en-v1.5', 'facebook/bart-large-cnn',
  'google-bert/bert-base-uncased', 'gpt2', 'openai-community/gpt2',
  // restrictive / gated (public card still readable)
  'stabilityai/stable-diffusion-xl-base-1.0',
  'meta-llama/Llama-3.1-8B-Instruct', 'google/gemma-3-4b-it',
  'black-forest-labs/FLUX.1-dev',
  // case variant
  'SENTENCE-TRANSFORMERS/ALL-MINILM-L6-V2',
];
const licence = d => {
  let lic = d.cardData?.license;
  if ((!lic || lic === 'other' || lic === 'unknown') && d.cardData?.license_name)
    lic = d.cardData.license_name;
  return lic ?? (d.tags || []).find(t => t.startsWith('license:'))?.slice(8) ?? 'unknown';
};
console.log(`ModelDocket live HF proof — ${new Date().toISOString()}`);
console.log('downloads = trailing 30 days (Hub API field); downloadsAllTime shown separately');
let ok = 0;
for (const id of ids) {
  const expand = ['downloads','downloadsAllTime','likes','lastModified','pipeline_tag','library_name','gated','cardData','tags']
    .map(f => `expand[]=${encodeURIComponent(f)}`).join('&');
  const res = await fetch(`https://huggingface.co/api/models/${id}?${expand}`,
    { headers: { Origin: 'https://localhost' } });
  const d = await res.json().catch(() => ({}));
  if (res.ok) ok++;
  console.log(`\n${id}  HTTP ${res.status}  ACAO=${res.headers.get('access-control-allow-origin')}`);
  if (res.ok) console.log(
    `  licence=${licence(d)} downloads30d=${d.downloads} downloadsAllTime=${d.downloadsAllTime} likes=${d.likes}` +
    `\n  pipeline=${d.pipeline_tag ?? '-'} library=${d.library_name ?? '-'} lastModified=${d.lastModified} gated=${d.gated}`);
}
for (const id of ['nope/not-a-real-model-xyz', 'someuser/does-not-exist-12345']) {
  const res = await fetch(`https://huggingface.co/api/models/${id}`);
  console.log(`\n${id}  HTTP ${res.status} (unknown/private/gated-without-access: honest error in-app, nothing invented)`);
}
console.log(`\n${ok}/${ids.length} real models returned live public metadata.`);
