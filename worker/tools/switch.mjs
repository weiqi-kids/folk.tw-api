#!/usr/bin/env node
// api.folk.tw 切換開關。DNS 記錄的內容（主機 IP）全程不變，只動「是否經過 Cloudflare 代理」與 Worker 路由。
//   node worker/tools/switch.mjs status
//   node worker/tools/switch.mjs proxy-on     # 準備：流量改經 Cloudflare，仍由主機回應（等 10 分鐘讓舊 DNS 過期）
//   node worker/tools/switch.mjs worker-on    # 🔴 切換：一次呼叫，全部流量改由 Worker 回應
//   node worker/tools/switch.mjs worker-off   # 🔴 退回：一次呼叫，全部流量回到主機
//   node worker/tools/switch.mjs proxy-off    # 復原成切換前的樣子（只有 worker-off 之後才可以）
// 演練用 --host api-drill.folk.tw --script folk-api-test。
import { readFileSync } from 'node:fs';
const opt = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const cmd = process.argv[2], HOST = opt('host', 'api.folk.tw'), SCRIPT = opt('script', 'folk-api');
const ZONE = '0e34983c30c0256e902d977c6361b499', PATTERN = `${HOST}/*`;
const T = process.env.CLOUDFLARE_API_TOKEN || readFileSync(process.env.CF_TOKEN_FILE || '/root/.config/folk-tw/cf-token', 'utf8').trim();
async function cf(path, method = 'GET', body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${ZONE}${path}`, { method, headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!j.success) throw new Error(`${method} ${path}：${j.errors?.map((e) => e.message).join('；')}`);
  return j.result;
}
const records = async () => (await cf(`/dns_records?name=${HOST}&per_page=50`)).filter((r) => ['A', 'AAAA'].includes(r.type));
const route = async () => (await cf('/workers/routes')).find((r) => r.pattern === PATTERN);
const recs = await records(), rt = await route();
const proxied = recs.length > 0 && recs.every((r) => r.proxied);
const setProxy = (on) => cf('/dns_records/batch', 'POST', { patches: recs.map((r) => ({ id: r.id, proxied: on })) });

if (cmd === 'proxy-on') await setProxy(true);
else if (cmd === 'worker-on') {
  if (!proxied) throw new Error('還沒 proxy-on，路由不會生效');
  if (!rt) await cf('/workers/routes', 'POST', { pattern: PATTERN, script: SCRIPT });
} else if (cmd === 'worker-off') { if (rt) await cf(`/workers/routes/${rt.id}`, 'DELETE'); }
else if (cmd === 'proxy-off') {
  if (rt) throw new Error('Worker 還接著，先 worker-off');
  await setProxy(false);
} else if (cmd !== 'status') { console.error('用法：status | proxy-on | worker-on | worker-off | proxy-off'); process.exit(1); }
const r2 = await records(), t2 = await route();
console.log(`${HOST}：${r2.map((r) => `${r.type} ${r.proxied ? '經 Cloudflare' : '直連主機'}`).join('、') || '沒有記錄'}；Worker 路由 ${t2 ? t2.script : '無'}`);
