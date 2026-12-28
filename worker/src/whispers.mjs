// 同籤留言（送審制）。規則逐條沿用 ../../whispers.mjs：2–80 字、去換行、含網址／email／電話樣式拒收、
// 匿名（IP 只存 sha256 前 16 碼）、全部人工審核後才刊出（tools/review-whispers.mjs）。
import { exhausted, take, release } from './quota.mjs';
import { clientIp, readForm, sha256hex } from './util.mjs';

export const STAGES = ['deciding', 'waiting', 'decided', 'acting', 'passed'];
const BAD = /https?:\/\/|www\.|@[\w.-]+\.\w|\d{8,}|[0-9]{2,4}-[0-9]{6,8}/i;
const PER_IP = 5;

export function checkWhisper(stage, text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!STAGES.includes(stage)) return { error: 'bad_stage' };
  if ([...t].length < 2 || [...t].length > 80) return { error: 'bad_length' };
  if (BAD.test(t)) return { error: 'bad_content' };
  return { text: t };
}

export async function listWhispers(env, poem) {
  const r = await env.DB.prepare("SELECT id,stage,text FROM whispers WHERE poem=?1 AND status='approved' ORDER BY approved_seq").bind(poem).all();
  return r.results;
}

/** 回 [狀態碼, 本文] */
export async function postWhisper(req, env, catalog) {
  const body = await readForm(req, 4 * 1024);
  if (!body) return [413, { error: 'bad_request' }];
  const poem = String(body.poem || '');
  if (!catalog.poemSet.has(poem)) return [400, { error: 'bad_request' }];
  const ip = clientIp(req);
  const v = checkWhisper(String(body.stage || ''), body.text);
  if (v.error) return (await exhausted(env, 'whisper', ip, PER_IP)) ? [429, { error: 'quota' }] : [400, v];
  const slot = await take(env, 'whisper', ip, PER_IP);
  if (!slot) return [429, { error: 'quota' }];
  const id = crypto.randomUUID().slice(0, 8);
  try {
    await env.DB.prepare('INSERT INTO whispers(id,ts,ip,poem,stage,text) VALUES(?1,?2,?3,?4,?5,?6)')
      .bind(id, new Date().toISOString(), (await sha256hex(ip)).slice(0, 16), poem, String(body.stage), v.text).run();
  } catch (e) { await release(env, slot).catch(() => {}); throw e; }
  console.log(`[whisper] pending poem=${poem} id=${id}`);
  return [200, { ok: true }];
}
