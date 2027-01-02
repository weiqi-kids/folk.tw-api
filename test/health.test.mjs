import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeHealth } from '../health.mjs';

const setup = (over = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  return { dir, health: makeHealth({ poemCount: () => 756, whispersDir: dir, storeDirs: [dir], probeUrl: () => 'https://x/', fetchImpl: async () => ({ ok: true }), ...over }) };
};
const row = (id, ts) => JSON.stringify({ id, ts, ip: 'x', poem: 'p', stage: 'passed', text: '私人內容' });

test('正常：格式符合看板約定', async () => {
  const { dir, health } = setup();
  const h = await health();
  assert.equal(h.ok, true);
  assert.match(h.updated, /Z$/);
  assert.equal(h.max_age_hours, 0);
  assert.equal(h.waiting[0].count, 0);
  rmSync(dir, { recursive: true });
});
test('待審留言只給件數與最早時間，不外洩內容；決定留著的不算', async () => {
  const { dir, health } = setup();
  writeFileSync(join(dir, 'pending.jsonl'), `${row('a', '2026-12-02T00:00:00Z')}\n${row('b', '2026-12-01T00:00:00Z')}\n${row('c', '2026-08-01T00:00:00Z')}\n`);
  writeFileSync(join(dir, 'held.json'), '["c"]');
  const h = await health();
  assert.equal(h.ok, true, '有留言待審不是故障');
  assert.deepEqual(h.waiting[0], { key: 'whispers', label: '留言待審', count: 2, oldest: '2026-12-01T00:00:00Z' });
  assert.doesNotMatch(JSON.stringify(h), /私人內容|"ip"/);
  rmSync(dir, { recursive: true });
});
test('索取單只算近 14 天，只給件數與最早時間，不外洩個資', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'leads-')), leadsFile = join(dir, 'leads.jsonl');
  const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString(), t3 = ago(3);
  writeFileSync(leadsFile, [ago(20), ago(1), t3].map((ts) => JSON.stringify({ ts, name: '王小明', phone: '0900' })).join('\n') + '\n');
  const s = setup({ leadsFile });
  const h = await s.health();
  assert.equal(h.ok, true);
  assert.deepEqual(h.waiting[1], { key: 'leads', label: '近 14 天新索取單', count: 2, oldest: t3 });
  assert.doesNotMatch(JSON.stringify(h), /王小明|0900/);
  rmSync(dir, { recursive: true }); rmSync(s.dir, { recursive: true });
});
test('壞掉要說壞掉', async () => {
  const cases = [[{ poemCount: () => { throw new Error('/secret/path'); } }, '籤文資料讀不到'], [{ poemCount: () => 0 }, '籤文資料讀不到'],
    [{ storeDirs: ['/no/such/dir'] }, '留言或索取單存不進去'], [{ fetchImpl: async () => ({ ok: false }) }, '籤詩圖的底圖連不到'],
    [{ fetchImpl: async () => { throw new Error('x'); } }, '籤詩圖的底圖連不到'], [{ draftReady: () => false }, '索取單的回覆草稿建不出來']];
  for (const [over, want] of cases) {
    const { dir, health } = setup(over);
    const h = await health();
    assert.equal(h.ok, false);
    assert.equal(h.problem, want);
    rmSync(dir, { recursive: true });
  }
});
