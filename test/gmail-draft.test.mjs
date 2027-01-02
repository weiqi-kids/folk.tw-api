import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'draft-')), token = join(dir, 'token.json');
process.env.LEAD_OUTBOX_DIR = join(dir, 'outbox'); process.env.GOOGLE_GMAIL_TOKEN = token; process.env.FOLK_TEMPLES_JSON = join(dir, 'none.json');
const { buildMime, createDraft, draftReady } = await import('../gmail-draft.mjs');
const { buildLeadLetter, makeLeadDraft, parseLetter } = await import('../lead-draft.mjs');
test.after(() => rmSync(dir, { recursive: true }));

const row = { ts: '2027-01-02T00:00:00.000Z', name: '王小明', temple: '測試宮', phone: '', address: '', line: '', email: 'a@example.com', note: '', ref: '', variant: 'a' };
const fake = (account = 'service@yao.care') => {
  const calls = [];
  return { calls, fetchImpl: async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    const json = url.includes('/token') ? { access_token: 'x' } : url.endsWith('/profile') ? { emailAddress: account } : { id: 'd1' };
    return { ok: true, status: 200, json: async () => json };
  } };
};
const decode = (mime) => Buffer.from(mime.split('\r\n\r\n')[1], 'base64').toString();

test('沒有授權檔：說得出壞掉，也建不出草稿', async () => {
  assert.equal(draftReady(), false);
  await assert.rejects(createDraft({ to: 'a@example.com', subject: 's', body: 'b' }), /讀不到 Gmail 授權檔/);
  writeFileSync(token, JSON.stringify({ refresh_token: 'r', client_id: 'c', client_secret: 's' }));
  assert.equal(draftReady(), true);
});
test('一般索取單寄給對方，內部備註不進信', () => {
  const l = parseLetter(buildLeadLetter(row));
  assert.equal(l.to, 'a@example.com');
  assert.match(l.body, /^王小明 您好/);
  assert.doesNotMatch(l.body, /寄件紀錄|按鈕變體|\*\*主旨/);
});
test('有留言的寄給自己，留言在最上面', () => {
  const l = parseLetter(buildLeadLetter({ ...row, note: '想請問事情' }));
  assert.equal(l.to, 'service@yao.care');
  assert.match(l.subject, /要先讀留言/);
  assert.match(l.body, /> 想請問事情/);
});
test('中文主旨與正文編碼正確；收件人只准一個', () => {
  const subject = '神酷電子籤・回覆 很長很長的宮廟名稱測試測試測試測試 王小明';
  const mime = buildMime({ to: 'a@example.com', subject, body: '您好\n第二行\n' });
  const head = mime.split('\r\n\r\n')[0];
  assert.equal([...head.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((m) => Buffer.from(m[1], 'base64').toString()).join(''), subject);
  assert.ok(head.split('\r\n').every((l) => l.length <= 76));
  assert.equal(decode(mime), '您好\n第二行\n');
  for (const to of ['a@example.com,b@example.com', 'a@example.com\r\nBcc: x@example.com', 'abc']) assert.throws(() => buildMime({ to, subject, body: '' }), /單一 Email/);
});
test('只呼叫建草稿、不寄出；帳號不對就不建', async () => {
  const f = fake();
  assert.equal(await createDraft({ to: 'a@example.com', subject: 's', body: 'b' }, f), 'd1');
  assert.ok(f.calls.at(-1).url.endsWith('/drafts'));
  assert.ok(f.calls.every((c) => !/\/send/.test(c.url)));
  const g = fake('other@example.com');
  await assert.rejects(createDraft({ to: 'a@example.com', subject: 's', body: 'b' }, g), /授權的帳號不是/);
  assert.ok(g.calls.every((c) => !c.url.endsWith('/drafts')));
});
test('整條走完：信稿檔有落、回草稿編號', async () => {
  const real = globalThis.fetch; globalThis.fetch = fake().fetchImpl;
  try { const r = await makeLeadDraft(row); assert.equal(r.draftId, 'd1'); assert.deepEqual(readdirSync(process.env.LEAD_OUTBOX_DIR), [r.file]); } finally { globalThis.fetch = real; }
});
