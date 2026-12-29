// 給總管看板（LightChang/Izuna，DESIGN.md「health.json」）讀的狀態：每次實際檢查，不是固定回正常。
// 公開端點：只放布林、時間、件數與預先寫好的句子，🔴 不放留言內容、聯絡資料、路徑或錯誤原文。
// waiting＝等站主處理的件數，不算故障（ok 不受影響）；看板用它提醒。
// 緣起：2026-10-28 起照片生成全部失敗、留言堆了四個月沒人審，/healthz 都照樣回 ok。
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROBLEMS = {
  data: '籤文資料讀不到',
  store: '留言或索取單存不進去',
  image: '籤詩圖的底圖連不到',
};
const PROBE = 'https://cards.folk.tw/bg/v1/s/01/liushi_jiazi-1.jpg';

/** 待審留言；held.json 列的是看過、決定留著不刊的（例如求助內容），不再重複提醒。 */
export function whispersWaiting(dir) {
  const file = join(dir, 'pending.jsonl');
  if (!existsSync(file)) return { count: 0 };
  const held = new Set(existsSync(join(dir, 'held.json')) ? JSON.parse(readFileSync(join(dir, 'held.json'), 'utf8')) : []);
  const rows = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !held.has(r.id));
  return rows.length ? { count: rows.length, oldest: rows.map((r) => r.ts).sort()[0] } : { count: 0 };
}

export function makeHealth({ poemCount, whispersDir, storeDirs, probeUrl = process.env.CARD_PROBE_URL || PROBE, fetchImpl = fetch }) {
  let image = { at: 0, ok: true };
  return async () => {
    const bad = [];
    try { if (!(poemCount() > 0)) bad.push('data'); } catch { bad.push('data'); }
    let waiting = [];
    try {
      for (const d of storeDirs) accessSync(d, constants.W_OK);
      waiting = [{ key: 'whispers', label: '留言待審', ...whispersWaiting(whispersDir) }];
    } catch { bad.push('store'); }
    if (Date.now() - image.at > 5 * 60_000) {
      const ok = await fetchImpl(probeUrl, { method: 'HEAD', signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
      image = { at: ok ? Date.now() : Date.now() - 4 * 60_000, ok }; // 失敗一分鐘後就再試
    }
    if (!image.ok) bad.push('image');
    return {
      ok: bad.length === 0,
      updated: new Date().toISOString(),
      max_age_hours: 0,
      ...(bad.length ? { problem: bad.map((k) => PROBLEMS[k]).join('、') } : {}),
      waiting,
    };
  };
}
