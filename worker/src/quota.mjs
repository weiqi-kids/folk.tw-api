// 每日額度（台北日界線），放 D1：重啟不歸零，同時送出的請求也繞不過。
// 🔴 檢查與占用是同一句 INSERT … SELECT … WHERE，SQLite 單句原子；不可拆成先 SELECT 再 INSERT。
import { quotaSubject, sha256hex, taipeiDay } from './util.mjs';

const NO_CAP = 1e9;
const who = (env, day, ip) => sha256hex(`${env.QUOTA_SALT || ''}|${day}|${quotaSubject(ip)}`).then((h) => h.slice(0, 24));

/** 占用一次；額滿回 null，成功回可退還的 id。 */
export async function take(env, kind, ip, perIp, total = NO_CAP) {
  const day = taipeiDay();
  const w = await who(env, day, ip);
  const [, r] = await env.DB.batch([
    env.DB.prepare('DELETE FROM quota_use WHERE kind=?1 AND day<?2').bind(kind, day),
    env.DB.prepare(`INSERT INTO quota_use(day,kind,who) SELECT ?1,?2,?3
      WHERE (SELECT COUNT(*) FROM quota_use WHERE kind=?2 AND day=?1 AND who=?3) < ?4
        AND (SELECT COUNT(*) FROM quota_use WHERE kind=?2 AND day=?1) < ?5 RETURNING id`).bind(day, kind, w, perIp, total),
  ]);
  return r.results[0]?.id ?? null;
}
export const release = (env, id) => env.DB.prepare('DELETE FROM quota_use WHERE id=?1').bind(id).run();

/** 只看有沒有用完（內容不合格時決定回 429 還是 400，不占用）。 */
export async function exhausted(env, kind, ip, perIp) {
  const day = taipeiDay();
  const r = await env.DB.prepare('SELECT COUNT(*) n FROM quota_use WHERE kind=?1 AND day=?2 AND who=?3').bind(kind, day, await who(env, day, ip)).first();
  return r.n >= perIp;
}
