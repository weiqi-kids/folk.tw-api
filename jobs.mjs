// 例行工作的成敗，給總管看板讀（health.json 的 jobs）。2026-12-29 用戶決定：由專案自己回報，看板不讀主機。
// name 要與 LightChang/Izuna projects/folk.tw/config.yml 完全相同；多久沒成功算異常（36 小時）由看板判斷。
// 🔴 只給成敗與時間。讀不到紀錄就不列那一項（看板會顯示沒有紀錄），不可當成成功。
// 讀的都是主機上的檔：API 搬到 Cloudflare 時，這份要改成由主機（或 GitHub）送過去。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const time = (t) => { const d = new Date(t ?? NaN); return Number.isNaN(+d) ? undefined : d.toISOString(); };

/** 部署：lastResultOk／lastOkAt 由 folk.tw 的 local-deploy.sh 每輪寫；沒有新內容也算成功。 */
function deploy(file) {
  const s = json(file);
  const last = time(s.lastOkAt ?? s.lastSuccessAt);
  if (typeof s.lastResultOk !== 'boolean' && !last) return null;
  return { ok: s.lastResultOk ?? true, last_ok: last };
}

/** 流量：每日檔裡搜尋（gsc）與造訪（ga4）都拿到才算成功；最多往回找 7 天的最近一次成功。 */
function traffic(dir) {
  const files = readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().reverse().slice(0, 7);
  if (!files.length) return null;
  let ok;
  for (const f of files) {
    let d = null;
    try { d = json(join(dir, f)); } catch { /* 檔案壞掉＝那天沒成功 */ }
    const good = Boolean(d?.gsc && !d.gsc.error && d.ga4 && !d.ga4.error && time(d.generatedAt));
    ok ??= good;
    if (good) return { ok, last_ok: time(d.generatedAt) };
  }
  return { ok: false };
}

/** 只記最近一次成功時間的檔：有時間就是那次成功了，之後失敗會讓時間停住。 */
const stamp = (file, key) => { const t = time(json(file)[key]); return t ? { ok: true, last_ok: t } : null; };

export function makeJobs(paths, ttl = 60_000) {
  const sources = {
    網站部署: () => deploy(paths.deploy),
    流量收集: () => traffic(paths.traffic),
    'Cloudflare 用量檢查': () => stamp(paths.usage, 'lastRun'),
    廟宇與民俗資料: () => stamp(paths.intake, 'updated'),
  };
  let cache = { at: 0, jobs: [] };
  return () => {
    if (Date.now() - cache.at > ttl) {
      const jobs = Object.entries(sources).flatMap(([name, read]) => {
        try { const r = read(); return r ? [{ name, ...r }] : []; } catch { return []; }
      });
      cache = { at: Date.now(), jobs };
    }
    return cache.jobs;
  };
}
