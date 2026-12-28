# folk.tw-api

[folk.tw（神酷）](https://folk.tw) 的周邊 API（`api.folk.tw`）：

- **祈福籤詩圖**：照片上傳 → OpenAI 風格化 → 伺服器疊籤詩文字（照片即生即毀；每日／每 IP 限額）
- **風格底圖池**：無合作廟的「直接下載」從 `style-previews/*/backgrounds/`（不進版控）抽確定性底圖
- **預生成卡靜態供檔**：`/cards/<廟>/<籤>.png`
- **同籤留言（送審制）**：`/v1/whispers`，審核工具 `review-whispers.mjs`
- **宮廟電子籤索取收單**：`POST /v1/temple-lead`（folk.tw `/for-temples/` 表單）。
  🔴 個資落 `/root/.config/folk-tw/temple-leads.jsonl`（repo 外）＋Slack 通知，log 不記內容；
  與 `OPENAI_API_KEY` 無關，healthz 503 時照常收單

部署：pm2（`ecosystem.config.cjs`，服務名 `folk-qian-api`）。金鑰走 `.env`（不進版控）；
`OPENAI_API_KEY` 未設時 `/healthz` 回 503＝功能閘門，非故障。
規格與決策脈絡見 folk.tw repo 的 `docs/temple-partner-links.md` §P2 與 `docs/qian-interactive.md`。

## 資安防線（2026-12-07）

- **認人**：只用 `req.ip`；trust proxy 只信 NPM 容器那一跳（`client-ip.mjs`），客戶端自塞的 `X-Forwarded-For` 換不到新額度。
  ⚠️ 已知缺口在 NPM 端：IPv6 訪客經 docker-proxy 進 NPM，來源一律是 `172.18.0.1`——
  ① 本服務只能把所有 IPv6 訪客認成同一人（共用每 IP 額度）；
  ② NPM 全域 `set_real_ip_from 172.16.0.0/12`＋`real_ip_header X-Real-IP`，IPv6 訪客自帶 `X-Real-IP` 就能改掉 NPM 附加的值。
  全站每日上限 `DAILY_CAP` 仍兜住 OpenAI 花費上限。
- **上傳**：檔頭 magic bytes 只收 JPEG／PNG／WebP，其他 415；超過 8MB 回 413。
- **sharp**：一律經 `img()`（`limitInputPixels`、`failOn: 'warning'`），用不到的解碼器（HEIF、TIFF…）以 `sharp.block` 封鎖。
- **測試**：`npm test`（起子行程＋本機 mock OpenAI，不燒額度；`OPENAI_BASE_URL` 指向 mock）。

## Cloudflare 版（`worker/`，2026-12-28）

與 `server.mjs` 端點、狀態碼、快取標頭、錯誤格式相容；圖片全部預產放 R2，留言、額度、收單放 D1。

- 正式 `folk-api`：D1 `folk-api`（留言、額度、廟名）＋ `folk-temple-leads`（🔴 個資，獨立一庫）＋ R2 `folk-tw-cards`（公開網域 `cards.folk.tw`；不放 `folk-tw-assets`，那裡由網站部署流程 sync）。
  切換前只有 `folk-api.folk-tw.workers.dev`，那裡只能讀；POST 只收從 `api.folk.tw` 進來的。
- 測試 `folk-api-test`：獨立資料庫，OpenAI／Slack 接 `folk-api-mock`。
- 底圖原檔備份在私有桶 `folk-qian-src`。
- 金鑰（`wrangler secret put`）：`OPENAI_API_KEY`、`SLACK_BOT_TOKEN`、`QUOTA_SALT`；`GMAIL_CLIENT_ID`／`GMAIL_CLIENT_SECRET`／`GMAIL_REFRESH_TOKEN` 有設才會建回覆草稿。🔴 這份憑證的權限含寄信：只放正式 Worker，程式只准建草稿、不可加寄信路徑（測試會擋）。
- 待接看板：有新單時要能通知看板，只含件數與時間、不含個資。
- 🔴 能讀寫 D1 的 Cloudflare 權杖＝讀得到宮廟聯絡資料。D1 權限是整個帳戶的，不要把這種權杖放進別人能改流程的 repo。

| 要做什麼 | 指令 |
|---|---|
| 測試 | `cd worker && npm ci && npm test`；對測試版實打 `node tools/verify-remote.mjs --test` |
| 部署 | `cd worker && wrangler deploy`（測試版加 `--env test`；設 `CLOUDFLARE_API_TOKEN`） |
| 改了籤文、底圖、合作廟、風格 | `node worker/tools/build-cards.mjs --out <暫存>` → `node worker/tools/publish.mjs --out <暫存>`（要有 Noto CJK 字型，字型不同成品就不同） |
| 審留言 | `node worker/tools/review-whispers.mjs list｜approve <id…>｜reject <id…>` |
| 看收單 | `node worker/tools/leads.mjs`（筆數）／`list`（🔴 印出個資，只在自己的終端機跑） |

### 切換與退回（`worker/tools/switch.mjs`，DNS 記錄內容全程不變）

1. `switch.mjs proxy-on`：流量改經 Cloudflare、仍由主機回應。等 10 分鐘。這段期間主機把同一節點來的訪客當成同一人算額度。
2. `sync-host.mjs mirror`：主機新資料、審核結果搬進 D1。
3. 🔴 **`switch.mjs worker-on`**：切換。從這刻起只有 Worker 收單。
4. `sync-host.mjs pull`：補第 2、3 步之間主機收到的；一分鐘後再跑一次，兩次都要「主機有而 D1 沒有 0」。
   以內容雜湊／留言 id 去重，重跑不會重複。
- 退回：`switch.mjs worker-off`（立即回到主機）→ `sync-host.mjs push`（把 D1 多收的補回主機檔案）→ 要還原成最初的樣子再 `proxy-off`。
- 🔴 切換之後不可以再跑 `mirror`（會把主機沒有的留言當成已退件；腳本會擋）。
