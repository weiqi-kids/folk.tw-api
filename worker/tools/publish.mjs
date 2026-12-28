#!/usr/bin/env node
// 把 build-cards.mjs 的產物＋現成卡、縮圖、清單發佈到 R2（folk-tw-assets/qian/），逐檔核對 checksum。
//   node worker/tools/publish.mjs --out <build-cards 的輸出目錄> [--catalog-only]
// 清單 catalog.json 最後才上傳：Worker 只認清單裡的籤，圖沒到齊之前不會放行新籤。只 copy、不 sync，不刪 R2 上任何東西。
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[process.argv.indexOf('--out') + 1];
const ONLY = process.argv.includes('--catalog-only');
const REMOTE = process.env.QIAN_REMOTE || 'r2:folk-tw-assets/qian';
const ASSETS = process.env.QIAN_ASSETS || '/mnt/folk-tw/folk.tw-api';
const FOLK = process.env.FOLK_DIR || '/mnt/folk-tw/folk.tw';
const json = (f) => JSON.parse(readFileSync(`${FOLK}/src/data/${f}.json`, 'utf8'));
const rclone = (...a) => execFileSync('rclone', a, { stdio: ['ignore', 'inherit', 'inherit'] });
const root = join(OUT, 'qian');
mkdirSync(root, { recursive: true });

if (!ONLY) {
  cpSync(join(ASSETS, 'cards'), join(root, 'cards'), { recursive: true });
  cpSync(join(ASSETS, 'style-thumbs'), join(root, 'style-thumbs'), { recursive: true });
  for (const [dir, cc] of [['card', 86400], ['preview', 86400], ['overlay', 86400], ['cards', 3600], ['style-thumbs', 604800]]) {
    rclone('copy', join(root, dir), `${REMOTE}/${dir}`, '--checksum', '--transfers', '16', '--checkers', '16', '--fast-list', '--no-update-modtime', '--header-upload', `Cache-Control: public, max-age=${cc}`, '--stats', '0');
    rclone('check', join(root, dir), `${REMOTE}/${dir}`, '--one-way', '--checksum', '--fast-list');
  }
}
const catalog = {
  poems: json('poems').filter((p) => !p.draft).map((p) => p.id),
  partners: Object.fromEntries(json('temple-partners').filter((p) => p.active).map((p) => [p.temple, p.name])),
};
writeFileSync(join(root, 'catalog.json'), JSON.stringify(catalog));
rclone('copyto', join(root, 'catalog.json'), `${REMOTE}/catalog.json`, '--checksum', '--header-upload', 'Cache-Control: public, max-age=300');
console.log(`[publish] 清單：${catalog.poems.length} 籤、合作廟 ${Object.keys(catalog.partners).length}`);
