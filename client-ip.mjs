// express trust proxy 判準（2026-12-07）。
// 只信 NPM 容器（172.18.0.0/16）這一跳，但**排除閘道 172.18.0.1**：IPv6 訪客經 docker-proxy
// 進 NPM，NPM 看到的來源就是 172.18.0.1；若連它也信，express 會再往左取到客戶端自己塞的 XFF。
// 排除後 IPv6 訪客一律認成 172.18.0.1（與改版前相同，共用一份額度）。server.mjs 的 TRUST_PROXY 環境變數可覆寫（測試用）。
export const npmHop = (addr) => {
  const a = String(addr).replace(/^::ffff:/, '');
  return a.startsWith('172.18.') && a !== '172.18.0.1';
};
