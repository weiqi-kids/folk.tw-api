// api.folk.tw（Cloudflare Worker 版）。端點、狀態碼、快取標頭、CORS 與錯誤格式對齊 ../../server.mjs。
// 圖片全部預產好放在 R2（folk-tw-assets 的 qian/），這裡只供檔；部署、發佈、審核、切換見根目錄 README「Cloudflare 版」。
import { STYLE_PRESETS } from '../../style-presets.mjs';
import { listWhispers, postWhisper } from './whispers.mjs';
import { postLead } from './leads.mjs';
import { nnOf, postQianCard, presetByKey, randomPreset } from './qian-card.mjs';

const ORIGIN = 'https://folk.tw';

// 有效的籤、合作廟：發佈圖片時一起寫進 R2（tools/publish.mjs），10 分鐘重讀，改資料不必重新部署。
let cached = { at: 0, data: null };
async function catalog(env) {
  if (!cached.data || Date.now() - cached.at > 600_000) {
    try {
      const o = await env.ASSETS.get('qian/catalog.json');
      const d = await o.json();
      cached = { at: Date.now(), data: { ...d, poemSet: new Set(d.poems) } };
    } catch (e) {
      if (!cached.data) throw e;
      cached.at = Date.now() - 540_000; // 讀不到先用舊的，一分鐘後再試
      console.error('[catalog] 重讀失敗，沿用舊清單');
    }
  }
  return cached.data;
}

const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

/** 可快取的 JSON：帶弱 ETag、支援 304（express 版本來就有，前端大量重複造訪靠它省流量）。 */
async function cachedJson(req, body, headers = {}) {
  const buf = new TextEncoder().encode(JSON.stringify(body));
  const sum = Buffer.from(await crypto.subtle.digest('SHA-1', buf)).toString('base64').slice(0, 27);
  const etag = `W/"${buf.length.toString(16)}-${sum}"`;
  const h = { ETag: etag, ...headers };
  const inm = (req.headers.get('if-none-match') || '').split(',').map((s) => s.trim());
  if (inm.includes(etag) || inm.includes(etag.slice(2))) return new Response(null, { status: 304, headers: h });
  return new Response(buf, { headers: { ...h, 'Content-Type': 'application/json; charset=utf-8' } });
}

/** 從 R2 供檔（ETag／304／Range）。沒有這個檔回 null。 */
async function file(req, env, key, headers) {
  const get = (o) => (req.method === 'HEAD' ? env.ASSETS.head(key) : env.ASSETS.get(key, o));
  let obj;
  try { obj = await get({ onlyIf: req.headers, range: req.headers }); } catch { obj = await get({}); } // Range 格式不合就給整份
  if (!obj) return null;
  const h = new Headers({ 'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream', ETag: obj.httpEtag, 'Last-Modified': obj.uploaded.toUTCString(), 'Accept-Ranges': 'bytes', ...headers });
  if (req.method === 'HEAD') { h.set('Content-Length', String(obj.size)); return new Response(null, { headers: h }); }
  if (!obj.body) return new Response(null, { status: 304, headers: h });
  if (req.headers.has('range') && obj.range && (obj.range.length ?? obj.size) < obj.size) {
    const from = obj.range.offset ?? 0, len = obj.range.length ?? obj.size - from;
    h.set('Content-Range', `bytes ${from}-${from + len - 1}/${obj.size}`);
    h.set('Content-Length', String(len));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set('Content-Length', String(obj.size));
  return new Response(obj.body, { headers: h });
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const notRouted = (req, path) => new Response(
  `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Cannot ${esc(req.method)} ${esc(path)}</pre>\n</body>\n</html>\n`,
  { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff' } });

// bare＝不需要籤清單：收單與健康檢查不可以因為 R2 清單讀不到而跟著壞
const ROUTES = [
  [/^\/healthz\/?$/i, { GET: healthz, bare: true }],
  [/^\/v1\/styles\/?$/i, { GET: styles, bare: true }],
  [/^\/v1\/card-preview\/([^/]+)\/([^/]+)\/?$/i, { GET: preview }],
  [/^\/v1\/qian-card\/([^/]+)\/?$/i, { GET: readyCard }],
  [/^\/v1\/qian-card\/?$/i, { POST: (c) => postQianCard(c.req, c.env, c.catalog), write: true }],
  [/^\/v1\/whispers\/([^/]+)\/?$/i, { GET: whispers }],
  [/^\/v1\/whispers\/?$/i, { POST: (c) => postWhisper(c.req, c.env, c.catalog), write: true }],
  [/^\/v1\/temple-lead\/?$/i, { POST: (c) => postLead(c.req, c.env, c.ctx), write: true, bare: true }],
  [/^\/(cards\/.+|style-thumbs\/.+)$/i, { GET: staticFile, noOptions: true, bare: true }],
];

function healthz({ req, env }) {
  if (!env.OPENAI_API_KEY) return [503, { ok: false, reason: 'no_api_key' }];
  return cachedJson(req, { ok: true });
}
function styles({ req }) {
  return cachedJson(req, STYLE_PRESETS.map((s) => ({ key: nnOf(s), name: s.name, thumb: `/style-thumbs/${nnOf(s)}.webp` })), { 'Cache-Control': 'public, max-age=3600' });
}
async function preview({ req, env, catalog, args: [poem, style] }) {
  const preset = presetByKey(style);
  if (!catalog.poemSet.has(poem) || !preset) return [404, { error: 'not_found' }];
  return (await file(req, env, `qian/preview/${nnOf(preset)}/${poem}.webp`, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400' })) ?? missing('card-preview', poem);
}
async function readyCard({ req, env, url, catalog, args: [poem] }) {
  const q = url.searchParams.get('style') || '';
  const wanted = presetByKey(q);
  if (q && !wanted) return [400, { error: 'bad_style' }];
  if (!catalog.poemSet.has(poem)) return [404, { error: 'not_found' }];
  return (await file(req, env, `qian/card/${nnOf(wanted ?? randomPreset())}/${poem}.png`, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' })) ?? missing('qian-card', poem);
}
function missing(what, poem) {
  console.error(`[${what}] R2 缺檔 poem=${poem}`); // 清單說有、檔案卻沒有＝發佈不完整
  return [500, { error: 'compose_failed' }];
}
async function whispers({ req, env, catalog, args: [poem] }) {
  if (!catalog.poemSet.has(poem)) return [404, { error: 'not_found' }];
  return cachedJson(req, { items: await listWhispers(env, poem) }, { 'Cache-Control': 'public, max-age=300' });
}
async function staticFile({ req, env, url, args: [path] }) {
  const thumbs = /^style-thumbs/i.test(path);
  const key = `qian/${path.replace(/^[^/]+/, (s) => s.toLowerCase())}`;
  return (await file(req, env, key, { 'Cache-Control': thumbs ? 'public, max-age=604800, immutable' : 'public, max-age=3600' })) ?? notRouted(req, url.pathname);
}

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  if (url.protocol === 'http:' && url.hostname === env.WRITE_HOST) return Response.redirect(`https://${url.host}${url.pathname}${url.search}`, 301);
  for (const [re, methods] of ROUTES) {
    const m = re.exec(url.pathname);
    if (!m) continue;
    const allow = methods.GET ? 'GET,HEAD' : 'POST';
    if (req.method === 'OPTIONS' && !methods.noOptions) return new Response(allow, { headers: { Allow: allow, 'Content-Type': 'text/html; charset=utf-8' } });
    const h = methods[req.method === 'HEAD' ? 'GET' : req.method];
    if (!h) break;
    // 切換前後只能有一邊收單：只有從正式網域進來才收，其他網址（workers.dev）一律不收
    if (methods.write && env.WRITE_HOST !== '*' && url.hostname !== env.WRITE_HOST) return [503, { error: 'not_active' }];
    let args;
    try { args = m.slice(1).map(decodeURIComponent); } catch { return [400, { error: 'bad_request' }]; }
    return h({ req, env, ctx, url, args, catalog: methods.bare ? null : await catalog(env) });
  }
  return notRouted(req, url.pathname);
}

export default {
  async fetch(req, env, ctx) {
    let r;
    try { r = await handle(req, env, ctx); } catch (e) {
      console.error(`[error] ${req.method} ${new URL(req.url).pathname.split('/').slice(0, 3).join('/')} ${String(e?.message).slice(0, 120)}`);
      r = [500, { error: 'internal' }];
    }
    if (Array.isArray(r)) r = reply(r[0], r[1]);
    r = new Response(req.method === 'HEAD' ? null : r.body, r);
    r.headers.set('Access-Control-Allow-Origin', ORIGIN);
    r.headers.set('Strict-Transport-Security', 'max-age=63072000; preload');
    return r;
  },
};
