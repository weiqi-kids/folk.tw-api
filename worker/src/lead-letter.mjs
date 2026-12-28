// 收單 → 回覆草稿的信稿。收件人規則與字句逐字沿用 ../../lead-draft.mjs（緣由見該檔檔頭），
// 只把「讀 temples.json 查廟名」換成呼叫端傳入 refName（來源頁那間廟的名稱，推測值、不可當成對方的廟）。
// test/worker.test.mjs 逐案比對兩份輸出相同；改信稿字句時兩邊一起改。
const SELF = 'service@yao.care';

const ownerName = (row, refName) => {
  const t = row.temple || refName;
  return t ? `${t} ${row.name}` : row.name;
};

/** 這一筆要寄給誰、主旨怎麼寫。純函式，好測。 */
export function routeLead(row) {
  if (row.note) {
    return { to: SELF, tag: '[要先讀留言]', reason: 'note' };
  }
  if (row.email) return { to: row.email, tag: '', reason: 'email' };
  if (row.line) return { to: SELF, tag: '[需用 LINE 聯絡]', reason: 'line' };
  if (row.phone) return { to: SELF, tag: '[需電話聯絡]', reason: 'phone' };
  return { to: SELF, tag: '[只留了地址]', reason: 'address' };
}

/** 給對方看的正文（不含任何內部備註）。 */
function replyBody(row, refName) {
  const guess = row.temple ? '' : refName;
  const who = row.temple ? `貴宮（${row.temple}）` : guess ? `貴宮` : '貴宮';
  const confirmLine = !row.temple && guess
    ? `您是從「${guess}」的頁面點進來的，想先確認貴宮是不是這一間（如果不是，跟我說正確的宮廟名就好）。`
    : '';
  return [
    `${row.name} 您好，`,
    '',
    '我是神酷（folk.tw）的負責人。您在我們網站留了資料，索取免費的電子籤貼紙，謝謝您。',
    ...(confirmLine ? ['', confirmLine] : []),
    '',
    `電子籤是一張小貼紙，貼在籤詩或籤筒上，香客求完籤拿手機一碰，就會打開那支籤的白話解說`,
    '（不用裝 App、不用另外設定）。解說頁有籤詩原文、白話解說與典故，可以聽語音朗讀，也有多語版本。',
    '貼紙由我們印好寄過去，沒有費用、沒有綁約，廟裡原本的籤與儀式完全照舊。',
    '',
    `為了把貼紙印對，想跟您確認三件事：`,
    '',
    `一、${who}供的是哪一套籤？（例如六十甲子籤、關聖帝君靈籤、觀音靈籤…）`,
    '二、籤筒有幾支？我們照數量印。',
    '三、寄送地址與收件人。',
    '',
    '回信告訴我就可以，我這邊安排寄出。',
    '',
    '神酷 folk.tw',
    'LINE 官方帳號：@616yhksm',
  ].join('\n');
}

/** 沒有 email 時，給站主直接複製到 LINE／電話上用的短版。 */
function shortScript(row) {
  return [
    `${row.name} 您好，我是神酷（folk.tw）的負責人。您在我們網站索取免費電子籤貼紙，`,
    '想跟您確認：貴宮供的是哪一套籤、籤筒幾支、寄送地址與收件人。',
    '貼紙我們印好寄過去，免費、不綁約，廟裡原本的籤與儀式完全照舊。',
  ].join('');
}

/** gmail_draft.py 吃的 markdown（格式契約見該檔 parse_letter）。 */
export function buildLeadLetter(row, refName = '') {
  const r = routeLead(row);
  const tw = new Date(row.ts).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' });
  const subject = `${r.tag ? r.tag + ' ' : ''}神酷電子籤・回覆 ${ownerName(row, refName)}`.trim();
  const head = [
    `**Email**：${r.to}`,
    `**主旨**：${subject}`,
    '',
    '---',
    '',
  ];
  const lead = [];
  if (r.reason === 'note') {
    lead.push(
      '⚠️ 這一筆有留言，**先讀完再決定怎麼回**——罐頭索取回覆可能完全答非所問。',
      '（實際發生過：一筆是宮廟指我們資料寫錯，一筆是香客把索取表單當問事窗口用。）',
      '',
      '對方留言逐字：',
      '',
      `> ${row.note}`,
      '',
      `對方填的宮廟名：${row.temple || `（未填）——從來源頁推測是「${refName || '不明'}」，未經確認`}`,
      '',
      '聯絡方式：'
        + [row.phone && `電話 ${row.phone}`, row.line && `LINE ${row.line}`,
           row.email && `Email ${row.email}`, row.address && `地址 ${row.address}`]
          .filter(Boolean).join('｜'),
      '',
      '---',
      '',
      '下面是一般索取單的標準回覆，確認留言不是別的事情之後再用：',
      '',
    );
  } else if (r.reason !== 'email') {
    lead.push(
      `⚠️ 對方沒留 Email，要用${r.reason === 'line' ? ` LINE（${row.line}）` : r.reason === 'phone' ? `電話（${row.phone}）` : `地址（${row.address}）`}聯絡，這封信寄不出去。`,
      '',
      '可直接複製的短版：',
      '',
      `> ${shortScript(row)}`,
      '',
      '---',
      '',
    );
  }
  const tail = [
    '',
    '',
    '## 寄件紀錄（內部）',
    '',
    `- 送單時間：${tw}（台北）`,
    `- 來源頁：${row.ref ? `${refName || row.ref}　https://folk.tw/temples/${encodeURIComponent(row.ref)}/` : '直接進站'}`,
    `- 按鈕變體：${row.variant || '—'}`,
    `- 收件人判定：${r.reason}`,
  ];
  return [...head, ...lead, replyBody(row, refName), ...tail].join('\n') + '\n';
}
