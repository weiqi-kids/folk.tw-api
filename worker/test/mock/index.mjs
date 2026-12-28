// 只給 folk-api-test 用的替身：OpenAI images/edits 回固定圖（R2 的 qian/card/01/guandi_lingqian-1.png 大小與真實產出相近）、
// Slack 回 ok。收到什麼只記「欄位名、prompt、照片位元組數」到測試 D1，不存照片。
let art;
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.hostname === 'slack.com') {
      const b = await req.json();
      await env.DB.prepare('INSERT INTO mock_calls(kind,detail) VALUES(?1,?2)').bind('slack', b.text).run();
      return Response.json({ ok: true });
    }
    if (url.hostname === 'api.openai.com') {
      const f = await req.formData();
      await env.DB.prepare('INSERT INTO mock_calls(kind,detail) VALUES(?1,?2)')
        .bind('openai', JSON.stringify({ keys: [...f.keys()], prompt: f.get('prompt'), model: f.get('model'), bytes: f.get('image').size })).run();
      art ??= Buffer.from(await (await env.ASSETS.get('qian/test/art.png')).arrayBuffer()).toString('base64');
      return new Response(`{"created":1,"data":[{"b64_json":"${art}"}]}`, { headers: { 'content-type': 'application/json' } });
    }
    return new Response('mock', { status: 404 });
  },
};
