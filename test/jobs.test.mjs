import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeJobs } from '../jobs.mjs';

const T1 = '2026-12-27T01:00:00.000Z', T2 = '2026-12-28T01:00:00.000Z';
function run(files) {
  const dir = mkdtempSync(join(tmpdir(), 'jobs-'));
  mkdirSync(join(dir, 'traffic'));
  for (const [f, v] of Object.entries(files)) writeFileSync(join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  const out = makeJobs({ deploy: join(dir, 'deploy.json'), traffic: join(dir, 'traffic'), usage: join(dir, 'usage.json'), intake: join(dir, 'intake.json') })();
  rmSync(dir, { recursive: true });
  return Object.fromEntries(out.map(({ name, ...r }) => [name, r]));
}
const day = (at, over = {}) => ({ generatedAt: at, gsc: {}, ga4: {}, ...over });

test('四項都成功', () => {
  assert.deepEqual(run({ 'deploy.json': { lastResultOk: true, lastOkAt: T2, lastSuccessAt: T1 }, 'traffic/2026-12-28.json': day(T2), 'usage.json': { lastRun: T2, sent: ['x'] }, 'intake.json': { updated: T1 } }), {
    網站部署: { ok: true, last_ok: T2 }, 流量收集: { ok: true, last_ok: T2 }, 'Cloudflare 用量檢查': { ok: true, last_ok: T2 }, 廟宇與民俗資料: { ok: true, last_ok: T1 } });
});
test('最近一次失敗要報失敗，並留著上次成功的時間', () => {
  const r = run({ 'deploy.json': { lastResultOk: false, lastOkAt: T1 }, 'traffic/2026-12-27.json': day(T1), 'traffic/2026-12-28.json': day(T2, { gsc: { error: '/secret/path' } }), 'traffic/2026-12-28-calendar-gaps.json': day(T2) });
  assert.deepEqual(r, { 網站部署: { ok: false, last_ok: T1 }, 流量收集: { ok: false, last_ok: T1 } });
});
test('沒有紀錄或檔案壞掉：不列，不可當成成功', () => {
  assert.deepEqual(run({}), {});
  assert.deepEqual(run({ 'deploy.json': {}, 'usage.json': '{壞', 'intake.json': { updated: '不是時間' }, 'traffic/2026-12-28.json': '{壞' }), { 流量收集: { ok: false } });
});
