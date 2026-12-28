#!/usr/bin/env node
// 籤詩圖全量預產（給 Cloudflare R2；api.folk.tw 的 Worker 只供檔、不即時合成）。
//
//   node worker/tools/build-cards.mjs --out <暫存目錄> [--styles 01,02] [--compare-cache]
//
// 用的就是 server.mjs 線上那套疊字程式（overlay.mjs／style.mjs），文字與排版一字未改。
// 產物（目錄結構＝R2 鍵，前綴 qian/）：
//   preview/<NN>/<籤>.webp          480×720，＝GET /v1/card-preview
//   card/<NN>/<籤>.png              1024×1536，＝GET /v1/qian-card（與 server.mjs 逐位元組相同）
//   overlay/<NN>/<籤>.webp          透明疊字層（無損）：風格框＋籤詩文字，給「上傳照片」疊在圖上
//   overlay/<NN>/<廟id>/<籤>.webp   同上，落款帶合作廟名
// 另寫 manifest-<styles>.tsv：鍵、sha256、位元組數、輸入雜湊。
//
// 底圖對應沿用 server.mjs 的 bgFor()：有同名底圖就用它，否則以籤 id 雜湊穩定映射（檔名排序後取餘數）。
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { overlaySvg } from '../../overlay.mjs';
import { cardStyleSvg } from '../../style.mjs';
import { STYLE_PRESETS } from '../../style-presets.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const ASSETS = process.env.QIAN_ASSETS || '/mnt/folk-tw/folk.tw-api';
const FOLK = process.env.FOLK_DIR || '/mnt/folk-tw/folk.tw';
const OUT = arg('out');
const only = arg('styles', '').split(',').filter(Boolean);
const COMPARE = process.argv.includes('--compare-cache');
if (!OUT) { console.error('要給 --out'); process.exit(1); }
sharp.concurrency(1);

const W = 1024, H = 1536;
const json = (f) => JSON.parse(readFileSync(`${FOLK}/src/data/${f}.json`, 'utf8'));
const sysName = new Map(json('divination-systems').map((s) => [s.id, s.name]));
const poems = json('poems').filter((p) => !p.draft).map((p) => ({ ...p, sysLabel: sysName.get(p.system) ?? p.system }));
const partners = json('temple-partners').filter((p) => p.active);
const sha = (b) => createHash('sha256').update(b).digest('hex');

export function bgIndex(files, poemId) {
  const exact = files.findIndex((f) => f.replace(/\.(png|jpe?g)$/i, '') === poemId);
  if (exact >= 0) return exact;
  let h = 0;
  for (const c of poemId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % files.length;
}
const rows = [];
function emit(key, buf, input) {
  const f = join(OUT, 'qian', key);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, buf);
  rows.push([`qian/${key}`, sha(buf), buf.length, input].join('\t'));
}
const blank = { create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } };
async function overlay(layers) {
  const raw = await sharp(blank).composite(layers).raw().toBuffer();
  const webp = await sharp(raw, { raw: { width: W, height: H, channels: 4 } }).webp({ lossless: true }).toBuffer();
  // 逐張解回來核對：看得見的像素必須完全相同
  const back = await sharp(webp).ensureAlpha().raw().toBuffer();
  for (let i = 0; i < raw.length; i += 4) {
    if (raw[i + 3] !== back[i + 3] || (raw[i + 3] && (raw[i] !== back[i] || raw[i + 1] !== back[i + 1] || raw[i + 2] !== back[i + 2]))) {
      throw new Error('疊字層無損核對失敗');
    }
  }
  return webp;
}

let same = 0; const differ = [];
for (const preset of STYLE_PRESETS) {
  const nn = preset.key.slice(0, 2);
  if (only.length && !only.includes(nn)) continue;
  const dir = readdirSync(join(ASSETS, 'style-previews')).find((d) => d.startsWith(`${nn}-`));
  const bgDir = join(ASSETS, 'style-previews', dir, 'backgrounds');
  const files = readdirSync(bgDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort();
  const bgSha = files.map((f) => sha(readFileSync(join(bgDir, f))));
  for (const poem of poems) {
    const k = bgIndex(files, poem.id);
    const layers = (temple) => [{ input: cardStyleSvg(poem, W, H, preset) }, { input: overlaySvg(poem, temple, W, H, preset) }];
    const base = layers('');
    const input = sha(Buffer.concat([Buffer.from(bgSha[k]), base[0].input, base[1].input])).slice(0, 16);
    const full = await sharp(join(bgDir, files[k])).resize(W, H, { fit: 'cover' }).composite(base).png().toBuffer();
    const webp = await sharp(full).resize(480, 720).webp({ quality: 82 }).toBuffer();
    emit(`card/${nn}/${poem.id}.png`, full, input);
    emit(`preview/${nn}/${poem.id}.webp`, webp, input);
    emit(`overlay/${nn}/${poem.id}.webp`, await overlay(base), input);
    for (const p of partners) emit(`overlay/${nn}/${p.temple}/${poem.id}.webp`, await overlay(layers(p.name)), input);
    if (COMPARE) {
      const c = join(ASSETS, 'preview-cache', nn, `${poem.id}.webp`);
      if (!existsSync(c)) differ.push(`${nn}/${poem.id}\t無快取`);
      else {
        const old = readFileSync(c);
        if (old.equals(webp)) same++;
        else {
          const [a, b] = await Promise.all([sharp(old).raw().toBuffer(), sharp(webp).raw().toBuffer()]);
          let mx = 0; for (let i = 0; i < a.length; i++) mx = Math.max(mx, Math.abs(a[i] - b[i]));
          differ.push(`${nn}/${poem.id}\t像素最大差 ${mx}`);
        }
      }
    }
  }
  console.log(`[build-cards] 風格 ${nn} 完成：${poems.length} 籤`);
}
writeFileSync(join(OUT, `manifest-${only.join('_') || 'all'}.tsv`), rows.join('\n') + '\n');
if (COMPARE) {
  writeFileSync(join(OUT, `cache-diff-${only.join('_') || 'all'}.tsv`), differ.join('\n') + (differ.length ? '\n' : ''));
  console.log(`[build-cards] 與線上預覽快取比對：位元組相同 ${same}、不同 ${differ.length}`);
}
