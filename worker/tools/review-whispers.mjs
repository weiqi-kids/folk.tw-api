#!/usr/bin/env node
// 同籤留言審核（D1 版，取代主機的 review-whispers.mjs；用法相同）
//   node worker/tools/review-whispers.mjs list | approve <id…> | reject <id…>   （測試庫加 --test）
import { q, args } from './d1.mjs';

const [cmd, ...ids] = args;
if (!cmd || cmd === 'list') {
  const { results } = await q('api', "SELECT id,poem,stage,text FROM whispers WHERE status='pending' ORDER BY ts");
  if (!results.length) console.log('待審 0 則。');
  for (const w of results) console.log(`${w.id}  ${w.poem}  [${w.stage}]  ${w.text}`);
} else if (!['approve', 'reject'].includes(cmd) || !ids.length) {
  console.error('用法：list | approve <id…> | reject <id…>');
  process.exit(1);
} else {
  let done = 0;
  for (const id of ids) {
    const sql = cmd === 'approve'
      ? "UPDATE whispers SET status='approved', approved_seq=(SELECT COALESCE(MAX(approved_seq),0)+1 FROM whispers) WHERE id=?1 AND status='pending'"
      : "UPDATE whispers SET status='rejected', text='' WHERE id=?1 AND status='pending'";
    done += (await q('api', sql, [id])).meta.changes ? 1 : 0;
  }
  const { results } = await q('api', "SELECT COUNT(*) n FROM whispers WHERE status='pending'");
  console.log(`${cmd} ${done} 則；待審剩 ${results[0].n} 則。`);
}
