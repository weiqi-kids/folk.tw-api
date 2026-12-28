// 在 service@yao.care 的 Gmail 建「草稿」，永遠不寄（照 folk.tw-outreach/gmail_draft.py 的切法與 HTML 樣式）。
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}(?=.)/g, '$&\r\n');
const word = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?utf-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const EMAIL = /^[^\s@<>(),;:"\\[\]\x00-\x1f\x7f-\uffff]+@[a-z0-9.-]+\.[a-z0-9-]+$/i;

export function parseLetter(text) {
  const to = text.match(/^\*\*Email\*\*：\s*(\S+)\s*$/m)?.[1];
  const m = text.match(/^\*\*主旨\*\*：\s*(.+?)\s*$/m);
  const cut = text.lastIndexOf('## 寄件紀錄（內部）');
  if (!to || !m || cut < 0) throw new Error('信稿格式不合');
  let body = text.slice(m.index + m[0].length, cut);
  body = body.replace(/^\s*(-{3,}\s*)+/, '').trimEnd().replace(/\n\s*-{3,}\s*\n\s*$/, '\n').trimEnd();
  return { to, subject: m[1], body };
}
/** 信稿只用到段落、引言、分隔線、粗體，所以只轉這四種。 */
export function toHtml(md) {
  return md.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean).map((b) => {
    if (/^-{3,}$/.test(b)) return '<hr />';
    if (b.startsWith('> ')) return `<blockquote>\n<p>${esc(b.replace(/^> ?/gm, ''))}</p>\n</blockquote>`;
    return `<p>${esc(b)}</p>`;
  }).join('\n');
}
export function buildMime({ to, subject, body }, from) {
  // 收件人是訪客填的：不是單純的 email 就改寄給自己，不讓它混進標頭
  const rcpt = EMAIL.test(to) ? to : from;
  const B = `folk-${crypto.randomUUID()}`;
  const html = `<div style="font-family:-apple-system,'Noto Sans TC',sans-serif;\nfont-size:15px;line-height:1.7;color:#1a1a1a">\n${toHtml(body)}\n</div>`;
  return [
    `To: ${rcpt}`, `From: ${from}`, `Subject: ${word(subject)}`, 'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${B}"`, '',
    `--${B}`, 'Content-Type: text/plain; charset="utf-8"', 'Content-Transfer-Encoding: base64', '', b64(`${body}\n`),
    `--${B}`, 'Content-Type: text/html; charset="utf-8"', 'Content-Transfer-Encoding: base64', '', b64(html), `--${B}--`, '',
  ].join('\r\n');
}

export async function createDraft(env, letter) {
  const f = env.GMAIL_FETCHER ?? globalThis;
  const tok = await f.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN }),
  });
  if (!tok.ok) throw new Error(`gmail token ${tok.status}`);
  const auth = { Authorization: `Bearer ${(await tok.json()).access_token}` };
  const api = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const me = await f.fetch(`${api}/profile`, { headers: auth });
  if (!me.ok) throw new Error(`gmail profile ${me.status}`);
  const from = (await me.json()).emailAddress;
  if (from.toLowerCase() !== 'service@yao.care') throw new Error('gmail 授權的帳號不是 service@yao.care');
  const raw = Buffer.from(buildMime(parseLetter(letter), from)).toString('base64url');
  const r = await f.fetch(`${api}/drafts`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { raw } }) });
  if (!r.ok) throw new Error(`gmail draft ${r.status}`);
  return (await r.json()).id;
}
