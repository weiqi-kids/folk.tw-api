// 宮廟電子籤索取收單。🔴 個資：
//   - 只寫進獨立的 D1（綁定 LEADS），本服務沒有任何讀出內容的端點；讀取靠 tools/leads.mjs（要 Cloudflare 帳戶權限）。
//   - 不進 log、不進 Slack 內文；Slack 只說「有新單」。
//   - 驗證規則逐條沿用 ../../leads.mjs；website 是 honeypot（有值＝假裝成功、不落庫）。
//   - 先落庫、再回應、最後才通知與建草稿；通知失敗不影響收單，草稿失敗要在 Slack 出聲。
import { exhausted, take, release } from './quota.mjs';
import { clientIp, readForm, sha256hex } from './util.mjs';
import { createDraft } from './gmail.mjs';
import { buildLeadLetter } from './lead-letter.mjs';

const PER_IP = 3;
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const LEAD_KEYS = ['ts', 'name', 'temple', 'phone', 'address', 'line', 'email', 'note', 'ref', 'variant'];

export function parseLead(input) {
  if (clean(input.website, 10)) return { bot: true };
  const lead = {
    name: clean(input.name, 40), temple: clean(input.temple, 80), phone: clean(input.phone, 30),
    address: clean(input.address, 120), line: clean(input.line, 60), email: clean(input.email, 80),
    note: clean(input.note, 300), ref: clean(input.ref, 90), variant: clean(input.variant, 10),
  };
  if (!lead.name) return { error: 'need_name' };
  if (!lead.phone && !lead.line && !lead.email && !lead.address) return { error: 'need_contact' };
  return { lead };
}

export async function postLead(req, env, ctx) {
  const body = await readForm(req, 8 * 1024);
  if (!body) return [413, { error: 'bad_request' }];
  const ip = clientIp(req);
  const v = parseLead(body);
  if (v.error) return (await exhausted(env, 'lead', ip, PER_IP)) ? [429, { error: 'quota' }] : [400, v];
  const slot = await take(env, 'lead', ip, PER_IP);
  if (!slot) return [429, { error: 'quota' }];
  if (v.bot) return [200, { ok: true }];
  const row = { ts: new Date().toISOString(), ...v.lead };
  const hash = await sha256hex(JSON.stringify(row));
  try {
    await env.LEADS.prepare(`INSERT OR IGNORE INTO leads(hash,${LEAD_KEYS.join(',')}) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)`)
      .bind(hash, ...LEAD_KEYS.map((k) => row[k])).run();
  } catch (e) { await release(env, slot).catch(() => {}); throw e; }
  console.log('[lead] 收到電子籤索取（log 不記內容）');
  ctx.waitUntil(afterLead(env, row, hash));
  return [200, { ok: true }];
}

async function afterLead(env, row, hash) {
  let draft = '', why = 'Gmail 尚未設定';
  if (env.GMAIL_REFRESH_TOKEN) {
    try {
      const t = row.ref ? await env.DB.prepare('SELECT name FROM temples WHERE id=?1').bind(row.ref).first() : null;
      draft = await createDraft(env, buildLeadLetter(row, t?.name ?? ''));
    } catch (e) { why = String(e.message).slice(0, 80); console.error(`[lead] Gmail 草稿失敗：${why}`); }
  }
  const text = `📮 有一筆新的電子籤索取（folk.tw 給宮廟主持人的信）\n• 送單時間：${row.ts}\n`
    + (draft ? '• 回覆草稿已放進 service@yao.care 的 Gmail 草稿匣' : `⚠️ 沒有建成 Gmail 草稿（${why}），這一筆要手動回覆；內容用 worker/tools/leads.mjs list 讀`);
  let notified = 0;
  try { notified = (await slack(env, text)) ? 1 : 0; } catch (e) { console.error(`[lead] Slack 通知失敗（收單已落庫）：${String(e.message).slice(0, 80)}`); }
  await env.LEADS.prepare('UPDATE leads SET notified=?2, draft=?3 WHERE hash=?1').bind(hash, notified, draft).run();
}

async function slack(env, text) {
  if (!env.SLACK_BOT_TOKEN) return false;
  const res = await (env.SLACK_FETCHER ?? globalThis).fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ channel: env.SLACK_CHANNEL, text, unfurl_links: false, unfurl_media: false }),
  });
  const body = await res.json();
  if (!body.ok) throw new Error(body.error || 'slack_unknown');
  return true;
}
