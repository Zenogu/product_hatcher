// 後端設定，只在啟動時讀一次環境變數。金鑰不放在這裡，避免被一起印出或回傳。
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export type Config = {
  port: number;
  /** 專案、測試紀錄與修改版。 */
  dataDir: string;
  /** 加密後的金鑰與測試帳號；依 ADR-0003 不可放在 dataDir 內。 */
  secretsDir: string;
  modelId: string;
};

export const HOST = "127.0.0.1";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const home = join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "ux-agent-tester");
  const port = Number(env.UXT_PORT || 4310);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("UXT_PORT 必須是 1～65535 的整數");
  return {
    port,
    dataDir: resolve(env.UXT_DATA_DIR || join(home, "data")),
    secretsDir: resolve(env.UXT_SECRETS_DIR || join(home, "secrets")),
    modelId: "claude-opus-5-6",
  };
}
