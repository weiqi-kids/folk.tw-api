// 在 service@yao.care 的 Gmail 草稿匣建一封純文字草稿（2027-01-02）。
//
// 緣起：原本呼叫 folk.tw-outreach 的 gmail_draft.py，2026-12-29 那個專案的主機副本刪掉後，
//   索取單就建不出草稿，而且沒有人知道。收單服務不可以依賴別的專案的資料夾，所以收進本 repo。
// 🔴 只建草稿、永遠不寄：授權範圍是 gmail.compose，本檔也只呼叫 drafts.create。⛔ 不要加寄信。
// 🔴 授權檔沿用主機上原有的那一份（repo 外，本 repo 為 public），只讀不寫；錯誤訊息不得帶出內容。
import { accessSync, constants, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SENDER = 'service@yao.care';
const tokenFile = () => process.env.GOOGLE_GMAIL_TOKEN
  || join(process.env.GOOGLE_CONFIG_DIR || join(homedir(), '.config', 'google'), 'gmail_token.json');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

/** 授權檔在不在、欄位齊不齊（給 health 用；不連線）。 */
export function draftReady() {
  try {
    accessSync(tokenFile(), constants.R_OK);
    const t = JSON.parse(readFileSync(tokenFile(), 'utf8'));
    return !!(t.refresh_token && t.client_id && t.client_secret);
  } catch { return false; }
}

/** 組信。收件人只准一個正常地址、主旨去換行：兩者都可能來自訪客填的字。 */
export function buildMime({ to, subject, body }) {
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to)) throw new Error('收件人不是單一 Email');
  // 主旨逐段編碼：一段最多 75 個字元，且不可切在一個字中間
  const words = []; let cur = '';
  for (const ch of subject.replace(/[\r\n]+/g, ' ')) {
    if (Buffer.byteLength(cur + ch) > 39) { words.push(cur); cur = ''; }
    cur += ch;
  }
  words.push(cur);
  return [
    `From: ${SENDER}`, `To: ${to}`,
    `Subject: ${words.map((w) => `=?UTF-8?B?${b64(w)}?=`).join('\r\n ')}`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
    '', b64(body).replace(/.{76}/g, '$&\r\n'),
  ].join('\r\n');
}

async function call(what, fetchImpl, url, init) {
  const r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${what}失敗（HTTP ${r.status}）`);
  return r.json();
}

/** 建草稿，回 draft id。 */
export async function createDraft(letter, { fetchImpl = fetch } = {}) {
  const raw = Buffer.from(buildMime(letter), 'utf8').toString('base64url');
  let t;
  try { t = JSON.parse(readFileSync(tokenFile(), 'utf8')); } catch { throw new Error('讀不到 Gmail 授權檔'); }
  const { access_token } = await call('Gmail 授權更新', fetchImpl, 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: t.client_id, client_secret: t.client_secret }),
  });
  const headers = { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' };
  const api = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const me = await call('確認 Gmail 帳號', fetchImpl, `${api}/profile`, { headers });
  if (String(me.emailAddress).toLowerCase() !== SENDER) throw new Error(`授權的帳號不是 ${SENDER}`);
  const d = await call('建立草稿', fetchImpl, `${api}/drafts`, { method: 'POST', headers, body: JSON.stringify({ message: { raw } }) });
  return d.id;
}
