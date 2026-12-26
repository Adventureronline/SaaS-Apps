// Render public/icon.svg to Tauri + Android icon PNGs (and a PNG-in-ICO for Windows).
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
const svg = readFileSync(new URL('../public/icon.svg', import.meta.url), 'utf8');
const png = size => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
mkdirSync(new URL('../src-tauri/icons', import.meta.url), { recursive: true });
for (const [name, size] of [['32x32.png',32],['128x128.png',128],['128x128@2x.png',256],['icon.png',512]])
  writeFileSync(new URL(`../src-tauri/icons/${name}`, import.meta.url), png(size));
// ICO container wrapping a 256px PNG (valid for Windows Vista+).
const img = png(256); const ico = Buffer.alloc(22 + img.length);
ico.writeUInt16LE(0,0); ico.writeUInt16LE(1,2); ico.writeUInt16LE(1,4);
ico[6]=0; ico[7]=0; ico.writeUInt16LE(1,10); ico.writeUInt16LE(32,12);
ico.writeUInt32LE(img.length,14); ico.writeUInt32LE(22,18); img.copy(ico,22);
writeFileSync(new URL('../src-tauri/icons/icon.ico', import.meta.url), ico);
// Android mipmaps (if the android/ project exists)
const densities = { mdpi:48, hdpi:72, xhdpi:96, xxhdpi:144, xxxhdpi:192 };
for (const [d,size] of Object.entries(densities)) {
  const dir = new URL(`../android/app/src/main/res/mipmap-${d}/`, import.meta.url);
  if (!existsSync(dir)) continue;
  for (const f of ['ic_launcher.png','ic_launcher_round.png','ic_launcher_foreground.png'])
    writeFileSync(new URL(f, dir), png(f.includes('foreground') ? size*2 : size));
}
console.log('icons generated');
