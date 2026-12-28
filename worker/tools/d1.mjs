// D1 走 Cloudflare API 查詢（參數化，不產生含資料的暫存檔）。憑證：CLOUDFLARE_API_TOKEN，或主機上的 cf-token 檔。
import { readFileSync } from 'node:fs';
const ACCOUNT = '0850bcc93738258eaea51a046fda48fa';
const TEST = process.argv.includes('--test');
const IDS = TEST
  ? { api: 'b995bf7b-2b66-49bb-ada9-41fef0c90dee', leads: 'a2ed7fa3-08d9-4980-9850-881eeea37df9' }
  : { api: 'f2b19b98-ba58-468d-83cf-3d4c3bb32591', leads: '722bc862-3cbc-4a44-a8b0-6f6bcbd5ec1c' };
const token = () => process.env.CLOUDFLARE_API_TOKEN || readFileSync(process.env.CF_TOKEN_FILE || '/root/.config/folk-tw/cf-token', 'utf8').trim();

/** 單句查詢，回 { results, meta } */
export async function q(db, sql, params = []) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/d1/database/${IDS[db]}/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sql, params }),
  });
  const j = await r.json();
  if (!j.success) throw new Error(`D1 ${r.status}：${j.errors?.map((e) => e.message).join('；')}`); // 只印錯誤，不印參數
  return j.result[0];
}
export const args = process.argv.slice(2).filter((a) => a !== '--test');
