// 端到端：真的起 server.mjs（子行程），OpenAI 換成本機 mock——不打外部、不燒額度。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { sniffImage } from '../image-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, '..', 'server.mjs');

let mock, mockUrl, mockCalls = 0;
const procs = [];
let jpeg, png;

async function startServer(port, extraEnv = {}) {
  const p = spawn(process.execPath, [SERVER], {
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      FOLK_DIR: join(HERE, 'fixtures'),
      OPENAI_API_KEY: 'test-key',
      OPENAI_BASE_URL: mockUrl,
      IP_DAILY: '2',
      DAILY_CAP: '100',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(p);
  await new Promise((resolve, reject) => {
    p.stdout.on('data', (d) => String(d).includes('folk-qian-api on') && resolve());
    p.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  return `http://127.0.0.1:${port}`;
}

function form(photo, type = 'image/jpeg', name = 'p.jpg') {
  const fd = new FormData();
  fd.append('photo', new Blob([photo], { type }), name);
  fd.append('poem', 't-1');
  return fd;
}
const post = (base, fd, headers = {}) => fetch(`${base}/v1/qian-card`, { method: 'POST', body: fd, headers });

let A, B; // A：預設 trust proxy（本機連線不被信任）；B：信任 loopback（模擬 NPM 在前）
before(async () => {
  jpeg = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#c33' } }).jpeg().toBuffer();
  png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3c3' } }).png().toBuffer();
  const art = await sharp({ create: { width: 1024, height: 1536, channels: 3, background: '#468' } }).png().toBuffer();
  mock = createServer((req, res) => {
    mockCalls += 1;
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: [{ b64_json: art.toString('base64') }] }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  mockUrl = `http://127.0.0.1:${mock.address().port}`;
  A = await startServer(18495);
  B = await startServer(18496, { TRUST_PROXY: 'loopback' });
});
after(() => {
  for (const p of procs) p.kill();
  mock.close();
});

test('sniffImage 只認 JPEG／PNG／WebP 檔頭', () => {
  assert.equal(sniffImage(jpeg), 'image/jpeg');
  assert.equal(sniffImage(png), 'image/png');
  assert.equal(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffImage(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0')), null);
  assert.equal(sniffImage(Buffer.alloc(4)), null);
});

test('正常 JPEG 產出籤卡（1024×1536 PNG）', async () => {
  const before = mockCalls;
  const r = await post(A, form(jpeg));
  assert.equal(r.status, 200);
  const out = Buffer.from(await r.arrayBuffer());
  const meta = await sharp(out).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ['png', 1024, 1536]);
  assert.equal(mockCalls, before + 1);
});

test('非圖片、偽造 mimetype 一律 415，且不呼叫 OpenAI', async () => {
  const before = mockCalls;
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  assert.equal((await post(B, form(svg, 'image/jpeg'), { 'x-forwarded-for': '7.7.7.1' })).status, 415);
  assert.equal((await post(B, form(Buffer.from('hello world, not an image'), 'image/png', 'x.png'), { 'x-forwarded-for': '7.7.7.2' })).status, 415);
  const heic = Buffer.concat([Buffer.from('\0\0\0\x18ftypheic\0\0\0\0mif1heic'), Buffer.alloc(64)]);
  assert.equal((await post(B, form(heic, 'image/heic', 'x.heic'), { 'x-forwarded-for': '7.7.7.3' })).status, 415);
  assert.equal(mockCalls, before);
});

test('超過 8MB 的上傳回 413', async () => {
  const big = Buffer.concat([jpeg.subarray(0, 3), Buffer.alloc(9 * 1024 * 1024)]);
  assert.equal((await post(B, form(big), { 'x-forwarded-for': '7.7.7.4' })).status, 413);
});

test('直連時偽造 X-Forwarded-For 換不到新額度', async () => {
  // A 已在上一個測試用掉 1 張（IP_DAILY=2）
  const codes = [];
  for (const xff of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) codes.push((await post(A, form(png, 'image/png', 'p.png'), { 'x-forwarded-for': xff })).status);
  assert.deepEqual(codes, [200, 429, 429]);
});

test('代理在前時只認代理附加的最右值，客戶端塞的左側值無效', async () => {
  const codes = [];
  for (const spoof of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
    codes.push((await post(B, form(jpeg), { 'x-forwarded-for': `${spoof}, 9.9.9.9` })).status);
  }
  assert.deepEqual(codes, [200, 200, 429]);
  // 不同真實來源仍各自有額度
  assert.equal((await post(B, form(jpeg), { 'x-forwarded-for': '1.1.1.1, 8.8.8.8' })).status, 200);
});

test('npmHop：NPM 容器可信、閘道 172.18.0.1（IPv6 經 docker-proxy）不可信', async () => {
  const { npmHop } = await import('../client-ip.mjs');
  const { default: proxyaddr } = await import('proxy-addr');
  const ip = (xff, peer = '172.18.0.2') => proxyaddr({ connection: { remoteAddress: peer }, socket: { remoteAddress: peer }, headers: { 'x-forwarded-for': xff } }, npmHop);
  assert.equal(ip('6.6.6.6, 203.0.113.9'), '203.0.113.9'); // IPv4：取 NPM 附加的最右值
  assert.equal(ip('6.6.6.6, 172.18.0.1'), '172.18.0.1'); // IPv6：停在閘道，不往左取偽造值
  assert.equal(ip('6.6.6.6', '127.0.0.1'), '127.0.0.1'); // 非 NPM 直連：XFF 全不採信
  assert.equal(ip('6.6.6.6', '172.18.0.1'), '172.18.0.1');
});
