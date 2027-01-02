# folk.tw-api

[folk.tw（神酷）](https://folk.tw) 的周邊 API（`api.folk.tw`）：

- **祈福籤詩圖**：照片上傳 → OpenAI 風格化 → 伺服器疊籤詩文字（照片即生即毀；每日／每 IP 限額）
- **風格底圖池**：無合作廟的「直接下載」從 `style-previews/*/backgrounds/`（不進版控）抽確定性底圖
- **預生成卡靜態供檔**：`/cards/<廟>/<籤>.png`
- **同籤留言（送審制）**：`/v1/whispers`，審核工具 `review-whispers.mjs`
- **宮廟電子籤索取收單**：`POST /v1/temple-lead`（folk.tw `/for-temples/` 表單）。
  🔴 個資落 `/root/.config/folk-tw/temple-leads.jsonl`（repo 外）＋Slack 通知，log 不記內容；
  同時在 service@yao.care 的 Gmail 建一封回覆草稿（`gmail-draft.mjs`，只建不寄；授權檔 `~/.config/google/gmail_token.json` 在 repo 外），缺授權檔時 health.json 會報壞；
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

## 狀態回報（`GET /health.json`）

給總管看板讀：實際檢查籤文資料、留言與索取單能不能存、籤詩圖底圖連不連得到，壞了回 `ok:false` 與固定句子。`waiting` 是等站主處理的件數（待審留言），不算故障。`jobs` 是例行工作最近一次的成敗與最近成功時間（`jobs.mjs`），失敗不影響 `ok`。
看過但決定不刊也不退的留言，把 id 加進 `whispers/held.json`，就不會一直提醒。`/healthz` 只看 OpenAI 金鑰有沒有設，**不能用來判斷功能正常**。
