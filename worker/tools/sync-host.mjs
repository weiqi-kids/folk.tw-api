#!/usr/bin/env node
// 主機檔案 ↔ D1 補搬（留言、收單、廟名對照）。可重複跑：以留言 id、收單內容雜湊去重，不漏不重複。只印筆數，不印內容。
//   node worker/tools/sync-host.mjs mirror   # 切換前：主機為準（含主機上的核准／退件結果）
//   node worker/tools/sync-host.mjs pull     # 切換後：只把主機多收到的新資料補進 D1，不動 D1 既有狀態
//   node worker/tools/sync-host.mjs push     # 退回主機後：把 D1 多出來的資料補回主機檔案
//   node worker/tools/sync-host.mjs check    # 只比對，不寫
// 主機檔案永遠只追加、不刪除。
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { q, args } from './d1.mjs';

const mode = args[0];
if (!['mirror', 'pull', 'push', 'check'].includes(mode)) { console.error('用法：mirror | pull | push | check'); process.exit(1); }
if (mode === 'mirror' && !args.includes('--force')) {
  // 🔴 mirror 會把「主機沒有」的留言當成已退件。Worker 接手收單之後主機不再是準，只能用 pull。
  const s = execFileSync(process.execPath, [join(import.meta.dirname, 'switch.mjs'), 'status'], { encoding: 'utf8' });
  if (!process.argv.includes('--test') && !s.includes('Worker 路由 無')) { console.error('Worker 已接手，不可以再 mirror；要補資料用 pull'); process.exit(1); }
}
const API = process.env.QIAN_ASSETS || '/mnt/folk-tw/folk.tw-api';
const LEADS = process.env.TEMPLE_LEADS_FILE || '/root/.config/folk-tw/temple-leads.jsonl';
const TEMPLES = join(process.env.FOLK_DIR || '/mnt/folk-tw/folk.tw', 'src/data/temples.json');
const PENDING = join(API, 'whispers/pending.jsonl'), APPROVED = join(API, 'whispers/approved.json');
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const KEYS = ['ts', 'name', 'temple', 'phone', 'address', 'line', 'email', 'note', 'ref', 'variant'];
const canon = (o) => JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, o[k] ?? ''])));

// ── 收單 ──
const hostLeads = new Map(lines(LEADS).map((l) => { const c = canon(JSON.parse(l)); return [sha(c), JSON.parse(c)]; }));
const d1Leads = (await q('leads', `SELECT hash,${KEYS.join(',')} FROM leads`)).results;
const d1LeadMap = new Map(d1Leads.map((r) => [r.hash, r]));
const broken = d1Leads.filter((r) => sha(canon(r)) !== r.hash).length; // 重算雜湊＝逐欄內容核對
let nIn = 0, nOut = 0;
if (mode === 'mirror' || mode === 'pull') {
  for (const [h, r] of hostLeads) {
    if (d1LeadMap.has(h)) continue;
    // 主機收的單，通知與草稿都由主機做過了
    await q('leads', `INSERT OR IGNORE INTO leads(hash,${KEYS.join(',')},notified,draft) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,1,'host')`, [h, ...KEYS.map((k) => r[k])]);
    nIn++;
  }
}
if (mode === 'push') for (const r of d1Leads) if (!hostLeads.has(r.hash)) { appendFileSync(LEADS, canon(r) + '\n'); nOut++; }

// ── 留言 ──
const hostW = new Map();
for (const l of lines(PENDING)) { const w = JSON.parse(l); hostW.set(w.id, { ...w, status: 'pending' }); }
let seq = 0;
if (existsSync(APPROVED)) for (const [poem, list] of Object.entries(JSON.parse(readFileSync(APPROVED, 'utf8')))) for (const w of list) hostW.set(w.id, { ip: '', ...w, poem, status: 'approved', seq: ++seq });
const d1W = new Map((await q('api', 'SELECT * FROM whispers')).results.map((w) => [w.id, w]));
let wIn = 0, wUp = 0, wOut = 0;
if (mode === 'mirror' || mode === 'pull') {
  for (const w of hostW.values()) {
    const d = d1W.get(w.id);
    if (!d) { await q('api', 'INSERT OR IGNORE INTO whispers(id,ts,ip,poem,stage,text,status,approved_seq) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)', [w.id, w.ts, w.ip, w.poem, w.stage, w.text, w.status, w.seq ?? null]); wIn++; }
    else if (mode === 'mirror' && d.status !== w.status) { await q('api', 'UPDATE whispers SET status=?2, approved_seq=?3 WHERE id=?1', [w.id, w.status, w.seq ?? null]); wUp++; }
  }
  if (mode === 'mirror') for (const d of d1W.values()) if (!hostW.has(d.id) && d.status !== 'rejected') { await q('api', "UPDATE whispers SET status='rejected', text='' WHERE id=?1", [d.id]); wUp++; } // 主機上已退件
}
if (mode === 'push') for (const d of d1W.values()) if (!hostW.has(d.id) && d.status === 'pending') { const { id, ts, ip, poem, stage, text } = d; appendFileSync(PENDING, JSON.stringify({ id, ts, ip, poem, stage, text }) + '\n'); wOut++; }

// ── 廟名對照（信稿用）：只補有變的 ──
let tN = 0;
if (mode === 'mirror' && existsSync(TEMPLES)) {
  const want = JSON.parse(readFileSync(TEMPLES, 'utf8')).map((t) => [t.id, t.name]);
  const have = new Map((await q('api', 'SELECT id,name FROM temples')).results.map((t) => [t.id, t.name]));
  const todo = want.filter(([id, n]) => have.get(id) !== n);
  for (let i = 0; i < todo.length; i += 50) {
    const part = todo.slice(i, i + 50);
    await q('api', `INSERT OR REPLACE INTO temples(id,name) VALUES ${part.map(() => '(?,?)').join(',')}`, part.flat());
    tN += part.length;
  }
}

// ── 對帳 ──
const L = (await q('leads', 'SELECT hash FROM leads')).results.map((r) => r.hash);
const W = new Map((await q('api', 'SELECT id,status,text,poem,stage,ts,ip FROM whispers')).results.map((w) => [w.id, w]));
const hL = new Map(lines(LEADS).map((l) => [sha(canon(JSON.parse(l))), 1]));
const missL = [...hL.keys()].filter((h) => !L.includes(h)).length;
const badW = [...hostW.values()].filter((w) => { const d = W.get(w.id); return !d || (d.status !== 'rejected' && ['ts', 'poem', 'stage', 'text', 'ip'].some((k) => d[k] !== w[k])); }).length;
console.log(`收單：主機 ${hL.size}、D1 ${L.length}；主機有而 D1 沒有 ${missL}、D1 內容與雜湊不符 ${broken}；補進 D1 ${nIn}、補回主機 ${nOut}`);
console.log(`留言：主機 ${hostW.size}、D1 ${W.size}；主機有而 D1 缺或內容不同 ${badW}；補進 D1 ${wIn}、改狀態 ${wUp}、補回主機 ${wOut}`);
if (mode === 'mirror') console.log(`廟名對照：更新 ${tN}`);
if (missL || badW || broken) process.exit(1);
