#!/usr/bin/env node
// 讀宮廟索取單。🔴 list 會印出個資，只給站主在自己的終端機跑；不要在會留記錄的地方（CI、共用對話）執行。
//   node worker/tools/leads.mjs            # 只印筆數、還沒建草稿／沒通知到的筆數
//   node worker/tools/leads.mjs list [n]   # 最近 n 筆全文（預設 20）
import { q, args } from './d1.mjs';

if (args[0] === 'list') {
  const { results } = await q('leads', 'SELECT * FROM leads ORDER BY ts DESC LIMIT ?1', [Number(args[1] || 20)]);
  for (const { hash, ...r } of results) console.log(Object.entries(r).filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${v}`).join('\n') + '\n');
} else {
  const { results } = await q('leads', "SELECT COUNT(*) n, SUM(draft='') d, SUM(notified=0) s, MAX(ts) t FROM leads");
  console.log(`共 ${results[0].n} 筆；沒有草稿 ${results[0].d ?? 0} 筆；沒通知到 ${results[0].s ?? 0} 筆；最後一筆 ${results[0].t ?? '—'}`);
}
