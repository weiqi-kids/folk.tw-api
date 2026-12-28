#!/usr/bin/env node
// 對「測試版」folk-api-test 實打驗收（OpenAI／Slack 是替身、資料庫是測試庫，不碰正式資料）。
//   node worker/tools/verify-remote.mjs --test
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { q } from './d1.mjs';
if (!process.argv.includes('--test')) { console.error('只能對測試版跑，要帶 --test'); process.exit(1); }
const B = 'https://folk-api-test.folk-tw.workers.dev', CDN = 'https://cards.folk.tw';
const POEM = 'guandi_lingqian-1', TEMPLE = 'moi_10478_碧雲宮';
const reset = () => q('api', 'DELETE FROM quota_use');
const form = (o, headers = {}) => ({ method: 'POST', body: new URLSearchParams(o), headers });
const up = (photo, fields = {}, headers = {}) => {
  const fd = new FormData(); fd.append('photo', new Blob([photo], { type: 'image/jpeg' }), 'p.jpg');
  for (const [k, v] of Object.entries({ poem: POEM, ...fields })) fd.append(k, v);
  return fetch(`${B}/v1/qian-card`, { method: 'POST', body: fd, headers });
};
const ok = (m) => console.log(`✓ ${m}`);
const raw = async (b) => sharp(Buffer.from(b)).removeAlpha().raw().toBuffer();
const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#c33' } }).jpeg().toBuffer();
const noise = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).jpeg({ quality: 88 }).toBuffer();
const big = noise.length < 8 * 1024 * 1024 ? Buffer.concat([noise, Buffer.alloc(8 * 1024 * 1024 - noise.length - 10)]) : noise.subarray(0, 8 * 1024 * 1024 - 10);

await reset();
for (const [label, fields] of [['一般', { style: '01' }], ['合作廟', { temple: TEMPLE }]]) {
  const t = Date.now();
  const a = await up(big, fields), full = await a.arrayBuffer();
  assert.equal(a.status, 200);
  const c = await up(small, { ...fields, compose: 'client' });
  assert.equal(c.status, 200);
  assert.equal(c.headers.get('access-control-expose-headers'), 'X-Qian-Style, X-Qian-Text, X-Qian-Overlay');
  const art = Buffer.from(await c.arrayBuffer());
  const layer = Buffer.from(await (await fetch(c.headers.get('x-qian-overlay'))).arrayBuffer());
  const want = await raw(await sharp(art).resize(1024, 1536, { fit: 'cover' }).composite([{ input: layer }]).png().toBuffer());
  const got = await raw(full), base = await raw(art);
  let mx = 0, changed = 0; for (let i = 0; i < want.length; i++) { mx = Math.max(mx, Math.abs(want[i] - got[i])); if (Math.abs(want[i] - base[i]) > 30) changed++; }
  assert.ok(changed > 20000, '疊字層沒有內容');
  console.log(`  ${label}：伺服器疊字 vs 瀏覽器疊字 最大差 ${mx}（${Date.now() - t}ms，8MB 照片）`);
  assert.ok(mx <= 4);
}
ok('上傳：伺服器疊字成品＝無字圖＋疊字層');
await reset();
const codes = (await Promise.all(Array.from({ length: 9 }, (_, i) => up(small, { compose: 'client' }, { 'X-Forwarded-For': `1.1.1.${i}`, 'X-Real-IP': `2.2.2.${i}`, 'True-Client-IP': `3.3.3.${i}`, Forwarded: `for=4.4.4.${i}` })))).map((r) => r.status).sort();
assert.deepEqual(codes, [...Array(5).fill(200), ...Array(4).fill(429)]);
ok('上傳：同時 9 張、每張換一組自塞來源標頭 → 5 張 200、4 張 429');
const spoof = await up(small, { compose: 'client' }, { 'CF-Connecting-IP': '9.9.9.9' });
assert.ok([403, 429].includes(spoof.status)); // Cloudflare 對自帶這個標頭的請求直接擋掉或覆寫
ok(`自帶 CF-Connecting-IP → ${spoof.status}`);
await reset();
assert.equal((await up(Buffer.concat([small, Buffer.alloc(9 * 1024 * 1024)]))).status, 413);
assert.equal((await up(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).status, 415);
assert.equal((await up(small, { poem: 'x' })).status, 400);
assert.equal((await up(small, { temple: 'x' })).status, 400);
ok('上傳：過大 413、非圖片 415、籤或廟不存在 400');
const w = (await Promise.all(Array.from({ length: 9 }, (_, i) => fetch(`${B}/v1/whispers`, form({ poem: POEM, stage: 'passed', text: `測試留言 ${i} 號` }))))).map((r) => r.status).sort();
assert.deepEqual(w, [...Array(5).fill(200), ...Array(4).fill(429)]);
const l = (await Promise.all(Array.from({ length: 6 }, (_, i) => fetch(`${B}/v1/temple-lead`, form({ name: `測試人${i}`, phone: '0900000000' }))))).map((r) => r.status).sort();
assert.deepEqual(l, [...Array(3).fill(200), ...Array(3).fill(429)]);
ok('留言同時 9 則收 5、收單同時 6 筆收 3');
await new Promise((r) => setTimeout(r, 2000));
const calls = (await q('api', 'SELECT kind,detail FROM mock_calls')).results;
assert.ok(calls.some((c) => c.kind === 'slack') && !calls.some((c) => c.kind === 'slack' && /測試人|0900000000/.test(c.detail)));
assert.ok(calls.filter((c) => c.kind === 'openai').every((c) => !/籤|碧雲宮|guandi/.test(JSON.parse(c.detail).prompt)));
ok('Slack 內文沒有個資、送給圖像模型的內容沒有籤詩');
for (const t of ['quota_use', 'whispers', 'mock_calls']) await q('api', `DELETE FROM ${t}`);
await q('leads', 'DELETE FROM leads');
