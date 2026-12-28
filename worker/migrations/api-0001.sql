-- D1「folk-api」：同籤留言、每日額度、廟名對照。
CREATE TABLE IF NOT EXISTS whispers (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  ip TEXT NOT NULL,                       -- sha256 前 16 碼，與主機版同
  poem TEXT NOT NULL,
  stage TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending｜approved｜rejected（退件清空 text，只留 id 防重複匯入）
  approved_seq INTEGER                    -- 核准順序＝刊出順序
);
CREATE INDEX IF NOT EXISTS whispers_poem ON whispers(poem, status, approved_seq);
CREATE INDEX IF NOT EXISTS whispers_status ON whispers(status, ts);

-- 每用掉一次額度一列；who 是加鹽雜湊，不存 IP。過期的列在下次寫入時清掉。
CREATE TABLE IF NOT EXISTS quota_use (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,
  who TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS quota_use_k ON quota_use(kind, day, who);

CREATE TABLE IF NOT EXISTS temples (id TEXT PRIMARY KEY, name TEXT NOT NULL);
