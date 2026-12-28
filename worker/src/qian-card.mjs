// POST /v1/qian-card：訪客照片 → OpenAI 風格化。
//   🔴 籤詩文字絕不交給圖像模型：prompt 只談畫風、明令不得出現文字；籤詩不會出現在送出的請求裡。
//      文字來自預產的透明疊字層（tools/build-cards.mjs 用同一套 overlay.mjs／style.mjs 產的）。
//   🔴 照片即生即毀：只存在這次請求的記憶體；不寫 R2／D1／快取，log 只記籤號、風格與狀態碼。
//
// 兩種回法：
//   compose=client → 回「沒有文字的圖」，標頭 X-Qian-Overlay 指出要疊哪一張疊字層，瀏覽器自己疊。
//   沒帶 compose   → 舊前端。用 Images 綁定把同一張疊字層疊好再回成品 PNG；疊不成就回 500，
//                    絕不把沒有籤詩的圖當成品交出去。
import { STYLE_PRESETS, DEFAULT_STYLE } from '../../style-presets.mjs';
import { sniffImage } from '../../image-guard.mjs';
import { take } from './quota.mjs';
import { clientIp, readLimited } from './util.mjs';

const MAX_PHOTO = 8 * 1024 * 1024;
const MAX_BODY = 10 * 1024 * 1024; // 與 NPM 的 client_max_body_size 相同
export const nnOf = (preset) => preset.key.slice(0, 2);
export const presetByKey = (v) => (v ? STYLE_PRESETS.find((s) => s.key.startsWith(v)) : null);
export const randomPreset = () => STYLE_PRESETS[Math.floor(Math.random() * STYLE_PRESETS.length)];

export function stylePrompt(preset) {
  const styleClause = preset.key.startsWith('01')
    ? '融入台灣廟宇氛圍——金色祥雲、紅燈籠光暈、裊裊香煙、柔和金光，水彩與工筆混合畫風，'
    : `藝術風格：${preset.name}，`;
  return '將這張照片轉為溫暖莊嚴的祈福畫面：保留原照片主體的樣貌與神韻，' + styleClause + '直式構圖。畫面中不得出現任何文字、字母或數字。';
}

async function stylize(env, photo, type, preset) {
  const fd = new FormData();
  fd.append('model', env.OPENAI_IMAGE_MODEL || 'gpt-image-1');
  fd.append('image', photo.slice(0, photo.size, type), `photo.${type.split('/')[1]}`);
  fd.append('size', '1024x1536');
  fd.append('quality', env.OPENAI_IMAGE_QUALITY || 'medium');
  fd.append('prompt', stylePrompt(preset));
  const res = await (env.OPENAI ?? globalThis).fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST', headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` }, body: fd,
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = '', code = '';
    try { const e = JSON.parse(text).error; msg = e?.message || ''; code = e?.code || e?.type || ''; } catch {}
    const refused = res.status === 400 && /safety|moderation|policy/i.test(msg);
    throw Object.assign(new Error(`openai ${res.status} ${code}`), { status: refused ? 422 : 502 });
  }
  // 直接切出 base64，不把好幾 MB 的字串再過一次 JSON.parse（省 CPU 額度）
  const m = /"b64_json"\s*:\s*"/.exec(text);
  const end = m ? text.indexOf('"', m.index + m[0].length) : -1;
  const out = end > 0 ? Buffer.from(text.slice(m.index + m[0].length, end), 'base64') : Buffer.alloc(0);
  const outType = sniffImage(out);
  if (!outType) throw Object.assign(new Error('openai returned non-image'), { status: 502 });
  return { out, outType };
}

/** 讀 multipart；回 { status, error } 或 { photo, fields } */
async function readUpload(req) {
  const ct = req.headers.get('content-type') || '';
  if (!/^multipart\/form-data\b/i.test(ct)) return { status: 400, error: 'bad_request' };
  // 瀏覽器一定帶 Content-Length（邊緣保證與實際長度相符）→ 直接交給原生解析，8MB 照片省下上百毫秒 CPU；
  // 沒帶的（chunked）才逐塊讀並計數。
  const len = Number(req.headers.get('content-length') || 0);
  if (len > MAX_BODY) return { status: 413, error: 'too_large' };
  let fd;
  if (len) {
    try { fd = await req.formData(); } catch { return { status: 400, error: 'bad_request' }; }
  } else {
    const raw = await readLimited(req, MAX_BODY);
    if (!raw) return { status: 413, error: 'too_large' };
    try { fd = await new Response(raw, { headers: { 'content-type': ct } }).formData(); } catch { return { status: 400, error: 'bad_request' }; }
  }
  const fields = Object.create(null); let photo = null, n = 0;
  for (const [k, v] of fd) {
    if (typeof v === 'string') {
      if (++n > 10 || Buffer.byteLength(v) > 4096) return { status: 400, error: 'bad_request' };
      fields[k] ??= v;
    } else {
      if (v.size > MAX_PHOTO) return { status: 413, error: 'too_large' };
      if (k !== 'photo' || photo) return { status: 400, error: 'bad_request' };
      photo = v; // 留在 Blob 裡原樣轉送，不搬進 JS 記憶體
    }
  }
  return { photo, fields };
}

/** 回 Response（圖）或 [狀態碼, 本文] */
export async function postQianCard(req, env, catalog) {
  const up = await readUpload(req);
  if (up.error) return [up.status, { error: up.error }];
  if (!env.OPENAI_API_KEY) return [503, { error: 'disabled' }];
  const { photo, fields } = up;
  const poem = String(fields.poem || '');
  const temple = String(fields.temple || '');
  // 廟要在合作名單、籤要真實存在
  if (!catalog.poemSet.has(poem) || (temple && !Object.hasOwn(catalog.partners, temple)) || !photo) return [400, { error: 'bad_request' }];
  const type = sniffImage(Buffer.from(await photo.slice(0, 16).arrayBuffer()));
  if (!type) return [415, { error: 'unsupported_media_type' }];
  if (!(await take(env, 'card', clientIp(req), Number(env.IP_DAILY || 5), Number(env.DAILY_CAP || 80)))) return [429, { error: 'quota' }];
  const styleParam = String(fields.style || '');
  const chosen = presetByKey(styleParam);
  if (styleParam && !chosen) return [400, { error: 'bad_style' }];
  const preset = chosen ?? (temple ? DEFAULT_STYLE : randomPreset());
  const nn = nnOf(preset);
  const overlayKey = `qian/overlay/${nn}/${temple ? `${temple}/` : ''}${poem}.webp`;
  try {
    const { out, outType } = await stylize(env, photo, type, preset);
    const headers = { 'Cache-Control': 'no-store', 'X-Qian-Style': nn };
    if (fields.compose === 'client') {
      headers['Content-Type'] = outType;
      headers['X-Qian-Text'] = 'none';
      headers['X-Qian-Overlay'] = `${env.CDN_BASE}/${overlayKey.split('/').map(encodeURIComponent).join('/')}`;
      headers['Access-Control-Expose-Headers'] = 'X-Qian-Style, X-Qian-Text, X-Qian-Overlay';
      console.log(`[qian-card] ok client temple=${temple || '-'} style=${nn} poem=${poem}`);
      return new Response(out, { headers });
    }
    const layer = await env.ASSETS.get(overlayKey);
    if (!layer) throw new Error('缺疊字層');
    const card = await env.IMAGES.input(new Response(out).body)
      .transform({ width: 1024, height: 1536, fit: 'cover' })
      .draw(env.IMAGES.input(layer.body))
      .output({ format: 'image/png' });
    console.log(`[qian-card] ok temple=${temple || '-'} style=${nn} poem=${poem}`);
    return new Response(card.image(), { headers: { ...headers, 'Content-Type': 'image/png' } });
  } catch (e) {
    console.error(`[qian-card] fail ${e.status ?? 500} ${String(e.message).slice(0, 120)}`);
    return [e.status ?? 500, { error: e.status === 422 ? 'photo_rejected' : 'generation_failed' }];
  }
}
