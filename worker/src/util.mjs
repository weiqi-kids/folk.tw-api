export const taipeiDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(d);

export async function sha256hex(v) {
  const h = await crypto.subtle.digest('SHA-256', typeof v === 'string' ? new TextEncoder().encode(v) : v);
  return Buffer.from(h).toString('hex');
}

// 認人：只採信 CF-Connecting-IP。它由 Cloudflare 邊緣寫入，客戶端自帶的同名標頭會被邊緣覆寫；
// X-Forwarded-For／X-Real-IP／True-Client-IP 一律不看。
export const clientIp = (req) => req.headers.get('cf-connecting-ip') || '?';

// 額度的「同一人」：IPv4 用整個位址；IPv6 用 /64（一個家用網路就有整段 /64，逐位址算等於沒有限制）。
export function quotaSubject(ip) {
  if (!ip.includes(':')) return ip;
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  const [head, tail] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** 讀請求本文，超過 max 立刻放棄（不信 Content-Length，也不把整包讀進記憶體才檢查）。超過回 null。 */
export async function readLimited(req, max) {
  if (Number(req.headers.get('content-length') || 0) > max) return null;
  if (!req.body) return new Uint8Array(0);
  const chunks = []; let n = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

/** 表單編碼；同名欄位以逗號相接（與 express 版 String([a,b]) 相同）。型別不符回空物件，過大回 null。 */
export async function readForm(req, max) {
  if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers.get('content-type') || '')) return {};
  const buf = await readLimited(req, max);
  if (!buf) return null;
  const p = new URLSearchParams(new TextDecoder().decode(buf));
  const o = Object.create(null);
  for (const k of new Set(p.keys())) o[k] = p.getAll(k).join(',');
  return o;
}
