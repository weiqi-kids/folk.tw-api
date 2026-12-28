// Worker 版端到端：workerd（miniflare）＋本機 D1／R2，OpenAI、Slack、Gmail 都是 mock，不打外部。
// 執行：cd worker && npm ci && npm test
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { STYLE_PRESETS } from '../../style-presets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const POEM = 'guandi_lingqian-1', TEMPLE = 'moi_10478_碧雲宮';
let mf, db, leads, dir, jpeg, png, overlayPng;
let openai = [], slack = [], gmail = [], openaiReply, slackOk = true;
const at = (path, init = {}, ip = '203.0.113.1') => mf.dispatchFetch(`https://api.folk.tw${path}`, { redirect: 'manual', ...init, headers: { 'cf-connecting-ip': ip, ...init.headers } });
const form = (o) => ({ method: 'POST', body: new URLSearchParams(o).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
async function upload(photo, fields = {}, { type = 'image/jpeg', ip, field = 'photo' } = {}) {
  const fd = new FormData();
  if (photo) fd.append(field, new Blob([photo], { type }), 'p.jpg');
  for (const [k, v] of Object.entries({ poem: POEM, ...fields })) fd.append(k, v);
  const r = new Response(fd);
  return at('/v1/qian-card', { method: 'POST', body: Buffer.from(await r.arrayBuffer()), headers: { 'content-type': r.headers.get('content-type') } }, ip);
}
const rows = async (d, sql) => (await d.prepare(sql).all()).results;
const settle = () => new Promise((r) => setTimeout(r, 300));

const opts = (over = {}) => ({
  modules: true, script: readFileSync(join(dir, 'index.js'), 'utf8'),
  compatibilityDate: '2026-07-30', compatibilityFlags: ['nodejs_compat'],
  bindings: { WRITE_HOST: 'api.folk.tw', CDN_BASE: 'https://cards.folk.tw', IP_DAILY: '2', DAILY_CAP: '100', SLACK_CHANNEL: 'C', OPENAI_API_KEY: 'test-key', SLACK_BOT_TOKEN: 'x', QUOTA_SALT: 's', GMAIL_CLIENT_ID: 'i', GMAIL_CLIENT_SECRET: 's', GMAIL_REFRESH_TOKEN: 'r', ...over },
  d1Databases: ['DB', 'LEADS'], r2Buckets: ['ASSETS'], images: { binding: 'IMAGES' },
  serviceBindings: {
    OPENAI: async (req) => { openai.push({ url: req.url, form: await req.formData() }); return openaiReply(); },
    SLACK_FETCHER: async (req) => { slack.push(await req.json()); return Response.json({ ok: slackOk, error: 'x' }); },
    GMAIL_FETCHER: async (req) => {
      if (req.url.includes('/token')) return Response.json({ access_token: 'a' });
      if (req.url.endsWith('/profile')) return Response.json({ emailAddress: 'service@yao.care' });
      gmail.push(Buffer.from((await req.json()).message.raw, 'base64url').toString()); return Response.json({ id: 'd1' });
    },
  },
});
async function seed() {
  db = await mf.getD1Database('DB'); leads = await mf.getD1Database('LEADS');
  for (const [d, f] of [[db, 'api'], [leads, 'leads']]) {
    const sql = readFileSync(join(HERE, `../migrations/${f}-0001.sql`), 'utf8').replace(/--.*$/gm, '');
    for (const s of sql.split(';').map((x) => x.trim()).filter(Boolean)) await d.prepare(s).run();
  }
  const r2 = await mf.getR2Bucket('ASSETS');
  await r2.put('qian/catalog.json', JSON.stringify({ poems: [POEM], partners: { [TEMPLE]: '碧雲宮' } }));
  for (const s of STYLE_PRESETS) {
    const nn = s.key.slice(0, 2);
    await r2.put(`qian/preview/${nn}/${POEM}.webp`, `webp-${nn}`, { httpMetadata: { contentType: 'image/webp' } });
    await r2.put(`qian/card/${nn}/${POEM}.png`, `png-${nn}`, { httpMetadata: { contentType: 'image/png' } });
    await r2.put(`qian/overlay/${nn}/${POEM}.webp`, overlayPng);
    await r2.put(`qian/overlay/${nn}/${TEMPLE}/${POEM}.webp`, overlayPng);
  }
  await r2.put(`qian/cards/${TEMPLE}/${POEM}.png`, 'card', { httpMetadata: { contentType: 'image/png' } });
  await r2.put('qian/style-thumbs/01.webp', 'thumb', { httpMetadata: { contentType: 'image/webp' } });
  await db.prepare('INSERT OR REPLACE INTO temples VALUES(?,?)').bind('t1', '聖善堂').run();
}
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'folk-api-'));
  await build({ entryPoints: [join(HERE, '../src/index.mjs')], bundle: true, format: 'esm', outfile: join(dir, 'index.js') });
  const solid = (background, w = 64, h = 64) => sharp({ create: { width: w, height: h, channels: 3, background } });
  jpeg = await solid('#c33').jpeg().toBuffer(); png = await solid('#3c3').png().toBuffer();
  const art = await solid('#468', 1024, 1536).png().toBuffer();
  overlayPng = await sharp({ create: { width: 1024, height: 1536, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 100, height: 100, channels: 4, background: '#fff' } }, left: 0, top: 0 }]).webp({ lossless: true }).toBuffer();
  openaiReply = () => Response.json({ created: 1, data: [{ b64_json: art.toString('base64') }] });
  mf = new Miniflare(opts());
  await seed();
});
after(async () => { await mf?.dispose(); if (dir) rmSync(dir, { recursive: true, force: true }); });
beforeEach(async () => { openai = []; slack = []; gmail = []; slackOk = true; await db.prepare('DELETE FROM quota_use').run(); });

test('讀取端點：狀態碼、快取標頭、CORS、304', async () => {
  for (const [p, status, cc, type] of [
    ['/healthz', 200, null, 'application/json; charset=utf-8'],
    ['/v1/styles', 200, 'public, max-age=3600', 'application/json; charset=utf-8'],
    [`/v1/card-preview/${POEM}/03`, 200, 'public, max-age=86400', 'image/webp'],
    [`/v1/qian-card/${POEM}?style=03`, 200, 'no-store', 'image/png'],
    [`/v1/whispers/${POEM}`, 200, 'public, max-age=300', 'application/json; charset=utf-8'],
    [`/cards/${encodeURIComponent(TEMPLE)}/${POEM}.png`, 200, 'public, max-age=3600', 'image/png'],
    ['/style-thumbs/01.webp', 200, 'public, max-age=604800, immutable', 'image/webp'],
    ['/v1/card-preview/none/03', 404, null, 'application/json; charset=utf-8'],
    [`/v1/card-preview/${POEM}/99`, 404, null, 'application/json; charset=utf-8'],
    [`/v1/qian-card/${POEM}?style=99`, 400, null, 'application/json; charset=utf-8'],
    ['/v1/whispers/none', 404, null, 'application/json; charset=utf-8'],
    ['/cards/x/none.png', 404, null, 'text/html; charset=utf-8'],
    ['/nope', 404, null, 'text/html; charset=utf-8'],
    ['/v1/temple-lead', 404, null, 'text/html; charset=utf-8'],
  ]) {
    const r = await at(p);
    assert.deepEqual([p, r.status, r.headers.get('cache-control'), r.headers.get('content-type')], [p, status, cc, type]);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://folk.tw');
    await r.arrayBuffer();
    const tag = r.headers.get('etag');
    if (status === 200 && tag) assert.equal((await at(p, { headers: { 'if-none-match': tag } })).status, 304, `304 ${p}`);
    const h = await at(p, { method: 'HEAD' });
    assert.equal(h.status, status, `HEAD ${p}`);
  }
  assert.equal(await (await at(`/v1/card-preview/${POEM}/07`)).text(), 'webp-07');
  assert.equal(await (await at(`/v1/qian-card/${POEM}?style=07`)).text(), 'png-07');
  const part = await at('/style-thumbs/01.webp', { headers: { range: 'bytes=1-2' } });
  assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 1-2/5', 'hu']);
  const o = await at('/v1/styles', { method: 'OPTIONS' });
  assert.deepEqual([o.status, o.headers.get('allow')], [200, 'GET,HEAD']);
});

test('非正式網域的 POST 一律不收，也不落任何資料', async () => {
  const body = new URLSearchParams({ poem: POEM, stage: 'passed', text: '不該被收', name: 'n', phone: '1' }).toString();
  for (const p of ['/v1/whispers', '/v1/temple-lead', '/v1/qian-card']) {
    const r = await mf.dispatchFetch(`https://folk-api.folk-tw.workers.dev${p}`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '203.0.113.7' } });
    assert.deepEqual([r.status, await r.json()], [503, { error: 'not_active' }]);
  }
  assert.equal((await rows(db, 'SELECT * FROM whispers')).length + (await rows(leads, 'SELECT * FROM leads')).length, 0);
});

test('留言：驗證、送審、只刊出已核准、每 IP 每日 5 則且同時送出也不超', async () => {
  const w = (o, ip) => at('/v1/whispers', form({ poem: POEM, stage: 'passed', text: '走過來了', ...o }), ip);
  const err = async (r) => [r.status, (await r.json()).error];
  assert.deepEqual(await err(await w({ poem: 'x' })), [400, 'bad_request']);
  assert.deepEqual(await err(await w({ stage: 'x' })), [400, 'bad_stage']);
  assert.deepEqual(await err(await w({ text: '短' })), [400, 'bad_length']);
  assert.deepEqual(await err(await w({ text: '長'.repeat(81) })), [400, 'bad_length']);
  for (const t of ['看 https://a.b', '打 0912345678', 'a@b.cc 找我']) assert.deepEqual(await err(await w({ text: t })), [400, 'bad_content']);
  assert.deepEqual(await err(await w({ text: 'x'.repeat(5000) })), [413, 'bad_request']);
  const codes = (await Promise.all(Array.from({ length: 12 }, (_, i) => w({ text: `同時 ${i} 號` })))).map((r) => r.status).sort();
  assert.deepEqual(codes, [...Array(5).fill(200), ...Array(7).fill(429)]);
  const all = await rows(db, "SELECT * FROM whispers WHERE status='pending'");
  assert.equal(all.length, 5);
  assert.match(all[0].ip, /^[0-9a-f]{16}$/);
  assert.deepEqual(await (await at(`/v1/whispers/${POEM}`)).json(), { items: [] });
  await db.prepare("UPDATE whispers SET status='approved', approved_seq=1 WHERE id=?").bind(all[2].id).run();
  assert.deepEqual(await (await at(`/v1/whispers/${POEM}`)).json(), { items: [{ id: all[2].id, stage: 'passed', text: all[2].text }] });
});

test('收單：落庫、Slack 不含個資、草稿、額度、honeypot、沒有讀出端點', async () => {
  const PII = { name: '王測試', temple: '測試宮', phone: '0900111222', email: 'someone@example.com', address: '測試路一號', line: 'lineid9', ref: 't1', variant: 'v6' };
  const l = (o, ip) => at('/v1/temple-lead', form(o), ip);
  assert.deepEqual([(await l({ phone: '1' })).status, (await l({ name: 'a' })).status], [400, 400]);
  assert.deepEqual(await (await l({ name: 'bot', website: 'x' }, '198.51.100.9')).json(), { ok: true });
  assert.equal((await rows(leads, 'SELECT * FROM leads')).length, 0);
  assert.deepEqual(await (await l(PII)).json(), { ok: true });
  await settle();
  const [row] = await rows(leads, 'SELECT * FROM leads');
  for (const [k, v] of Object.entries(PII)) assert.equal(row[k], v);
  assert.deepEqual([row.notified, row.draft], [1, 'd1']);
  assert.equal(slack.length, 1);
  for (const v of [PII.name, PII.temple, PII.phone, PII.email, PII.address, PII.line]) assert.ok(!JSON.stringify(slack).includes(v), 'Slack 內文不得有個資');
  assert.match(gmail[0], /^To: someone@example\.com\r\nFrom: service@yao\.care\r\n/);
  const codes = (await Promise.all(Array.from({ length: 8 }, () => l(PII)))).map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 200, 429, 429, 429, 429, 429, 429]);
  slackOk = false;
  assert.equal((await l(PII, '198.51.100.10')).status, 200); // Slack 掛掉照收
  for (const p of ['/v1/temple-lead', '/v1/temple-leads', '/leads']) assert.equal((await at(p)).status, 404);
});

test('上傳照片：成品含疊字層、compose=client 回無字圖並指出疊字層', async () => {
  const r = await upload(jpeg, { style: '03' });
  assert.equal(r.status, 200);
  const out = Buffer.from(await r.arrayBuffer());
  const m = await sharp(out).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['png', 1024, 1536]);
  // ⚠️ 本機 miniflare 沒有實作 draw()，「字真的疊上去」只能對測試版驗：tools/verify-remote.mjs
  const c = await upload(png, { compose: 'client', temple: TEMPLE }, { type: 'image/png', ip: '203.0.113.2' });
  assert.equal(c.status, 200);
  assert.deepEqual([c.headers.get('x-qian-text'), c.headers.get('x-qian-style'), c.headers.get('cache-control')], ['none', '01', 'no-store']);
  assert.equal(c.headers.get('x-qian-overlay'), `https://cards.folk.tw/qian/overlay/01/${encodeURIComponent(TEMPLE)}/${POEM}.webp`);
  const p2 = await sharp(Buffer.from(await c.arrayBuffer())).removeAlpha().raw().toBuffer();
  assert.deepEqual([p2[0], p2[1], p2[2]], [0x44, 0x66, 0x88]);
  // 送給圖像模型的東西裡沒有籤號、廟名、籤詩
  for (const { url, form: f } of openai) {
    assert.equal(url, 'https://api.openai.com/v1/images/edits');
    assert.deepEqual([...f.keys()].sort(), ['image', 'model', 'prompt', 'quality', 'size']);
    assert.match(f.get('prompt'), /不得出現任何文字、字母或數字/);
    assert.ok(![POEM, '碧雲宮', '籤'].some((x) => f.get('prompt').includes(x)));
  }
  // 照片不落地：R2 沒有新物件、D1 沒有任何欄位存到
  const r2 = await mf.getR2Bucket('ASSETS');
  assert.ok((await r2.list()).objects.every((o) => o.key.startsWith('qian/')));
  assert.equal((await r2.list()).objects.length, 1 + 40 + 2);
});

test('上傳照片：格式錯 415、過大 413、廟或籤不存在 400，都不呼叫 OpenAI 也不扣額度', async () => {
  const S = async (...a) => (await upload(...a)).status;
  assert.equal(await S(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')), 415);
  assert.equal(await S(Buffer.concat([Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic'), Buffer.alloc(64)])), 415);
  assert.equal(await S(Buffer.concat([jpeg.subarray(0, 3), Buffer.alloc(9 * 1024 * 1024)])), 413);
  assert.equal(await S(Buffer.concat([jpeg.subarray(0, 3), Buffer.alloc(12 * 1024 * 1024)])), 413);
  assert.equal(await S(jpeg, { poem: 'none' }), 400);
  assert.equal(await S(jpeg, { temple: '不存在的廟' }), 400);
  assert.equal(await S(jpeg, { temple: 'constructor' }), 400);
  assert.equal(await S(null), 400);
  assert.equal(await S(jpeg, {}, { field: 'other' }), 400);
  assert.equal(await S(jpeg, { x: 'y'.repeat(5000) }), 400);
  assert.equal((await at('/v1/qian-card', form({ poem: POEM }))).status, 400);
  assert.equal(openai.length, 0);
  assert.equal((await rows(db, 'SELECT * FROM quota_use')).length, 0);
});

test('上傳照片：OpenAI 拒絕 422、失敗 502、回傳非圖片 502', async () => {
  const keep = openaiReply;
  const run = async (reply, ip) => { openaiReply = reply; const r = await upload(jpeg, {}, { ip }); return [r.status, (await r.json()).error]; };
  try {
    assert.deepEqual(await run(() => Response.json({ error: { message: 'rejected by safety system' } }, { status: 400 }), '192.0.2.1'), [422, 'photo_rejected']);
    assert.deepEqual(await run(() => Response.json({ error: { message: 'billing hard limit', code: 'billing_hard_limit_reached' } }, { status: 400 }), '192.0.2.2'), [502, 'generation_failed']);
    assert.deepEqual(await run(() => Response.json({ data: [{ b64_json: Buffer.from('not image at all').toString('base64') }] }), '192.0.2.3'), [502, 'generation_failed']);
    assert.deepEqual(await run(() => new Response('<html>', { status: 503 }), '192.0.2.4'), [502, 'generation_failed']);
  } finally { openaiReply = keep; }
});

test('額度：同時送出不超過每 IP 與全站上限；自塞標頭換不到新額度；IPv6 以 /64 計', async () => {
  const codes = (await Promise.all(Array.from({ length: 10 }, (_, i) => upload(jpeg, {}, { ip: '203.0.113.50' })))).map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 200, ...Array(8).fill(429)]);
  assert.equal(openai.length, 2);
  const spoof = await at('/v1/whispers', form({ poem: POEM, stage: 'passed', text: '換個來源' })); assert.equal(spoof.status, 200);
  const fake = (h) => at('/v1/whispers', { ...form({ poem: POEM, stage: 'passed', text: '自塞標頭' }), headers: { 'content-type': 'application/x-www-form-urlencoded', ...h } }, '203.0.113.60');
  const got = [];
  for (let i = 0; i < 7; i++) got.push((await fake({ 'x-forwarded-for': `1.1.1.${i}`, 'x-real-ip': `2.2.2.${i}`, 'true-client-ip': `3.3.3.${i}` })).status);
  assert.deepEqual(got, [200, 200, 200, 200, 200, 429, 429]);
  const v6 = [];
  for (let i = 1; i <= 3; i++) v6.push((await upload(jpeg, {}, { ip: `2001:db8:1:2:${i}::${i}` })).status);
  assert.deepEqual(v6, [200, 200, 429]);
  assert.equal((await upload(jpeg, {}, { ip: '2001:db8:1:3::1' })).status, 200);
  // 全站上限
  await mf.setOptions(opts({ IP_DAILY: '5', DAILY_CAP: '3' })); await seed(); await db.prepare('DELETE FROM quota_use').run();
  const many = (await Promise.all(Array.from({ length: 9 }, (_, i) => upload(jpeg, {}, { ip: `198.18.0.${i}` })))).map((r) => r.status).sort();
  assert.deepEqual(many, [200, 200, 200, ...Array(6).fill(429)]);
});

test('沒有 OPENAI_API_KEY：healthz 與上傳 503，收單照常', async () => {
  await mf.setOptions(opts({ OPENAI_API_KEY: '' })); await seed();
  const h = await at('/healthz');
  assert.deepEqual([h.status, await h.json()], [503, { ok: false, reason: 'no_api_key' }]);
  assert.equal((await upload(jpeg)).status, 503);
  assert.equal((await at('/v1/temple-lead', form({ name: 'a', phone: '1' }), '192.0.2.77')).status, 200);
});

test('信稿：與主機版 lead-draft.mjs 逐字相同；MIME 收件人不能夾帶標頭', async () => {
  process.env.FOLK_TEMPLES_JSON = join(HERE, 'temples.fixture.json');
  const old = await import('../../lead-draft.mjs');
  const now = await import('../src/lead-letter.mjs');
  const { buildMime, parseLetter, toHtml } = await import('../src/gmail.mjs');
  const base = { ts: '2026-12-01T01:02:03.000Z', name: '王', temple: '', phone: '', address: '', line: '', email: '', note: '', ref: '', variant: '' };
  for (const o of [{ email: 'a@b.tw', temple: '某宮' }, { email: 'a@b.tw', ref: 't1' }, { line: 'x' }, { phone: '1', ref: 't1' }, { address: '某路' }, { note: '資料寫錯 ## 寄件紀錄（內部） <b>', email: 'a@b.tw', ref: 't1' }]) {
    const row = { ...base, ...o };
    assert.equal(now.buildLeadLetter(row, row.ref ? '聖善堂' : ''), old.buildLeadLetter(row));
    const p = parseLetter(now.buildLeadLetter(row, ''));
    assert.ok(!p.body.includes('送單時間') && p.body.includes('神酷 folk.tw'));
    assert.ok(!toHtml(p.body).includes('<b>'));
  }
  assert.match(buildMime({ to: 'a@b.tw,c@d.tw', subject: 's', body: 'b' }, 'service@yao.care'), /^To: service@yao\.care\r\n/);
});

test('Gmail 只准建草稿：程式裡沒有寄信端點', () => {
  const src = readFileSync(join(HERE, '../src/gmail.mjs'), 'utf8') + readFileSync(join(HERE, '../src/leads.mjs'), 'utf8');
  assert.ok(!/\/send\b|smtp/i.test(src));
  assert.deepEqual([...src.matchAll(/\$\{api\}(\/[\w/]+)/g)].map((m) => m[1]), ['/profile', '/drafts']);
});
