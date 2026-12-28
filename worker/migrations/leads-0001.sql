-- D1「folk-temple-leads」：宮廟索取單（🔴 個資）。獨立一個資料庫，Worker 只有 INSERT／標記，沒有任何讀出內容的端點。
CREATE TABLE IF NOT EXISTS leads (
  hash TEXT PRIMARY KEY,                  -- sha256(JSON.stringify(原始列))，匯入與補搬靠它不重複
  ts TEXT NOT NULL,
  name TEXT NOT NULL, temple TEXT NOT NULL, phone TEXT NOT NULL, address TEXT NOT NULL,
  line TEXT NOT NULL, email TEXT NOT NULL, note TEXT NOT NULL, ref TEXT NOT NULL, variant TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0,    -- Slack「有新單」已送出
  draft TEXT NOT NULL DEFAULT ''          -- Gmail 草稿 id；空字串＝還沒有草稿
);
CREATE INDEX IF NOT EXISTS leads_ts ON leads(ts);
