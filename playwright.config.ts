import { mkdtempSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

// 每次測試用系統分配的空埠與新的暫存資料夾，不會碰到使用中的產品。
// 設定檔會被每個 worker 重新載入，所以把第一次的結果放進環境變數共用。
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
const port = (process.env.UXT_E2E_PORT ??= String(await freePort()));
const temp = (process.env.UXT_E2E_DIR ??= mkdtempSync(join(tmpdir(), "uxt-e2e-")));
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results",
  // 同時最多 3 個瀏覽器；電腦過載時會逾時誤判。
  workers: 3,
  globalSetup: "./scripts/browser-turn.mjs",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  forbidOnly: true,
  // 每次存檔都等資料真的寫入磁碟；電腦忙碌時實測會超過預設的 5 秒。
  expect: { timeout: 15_000 },
  reporter: "list",
  use: { baseURL, channel: "chromium", viewport: { width: 1280, height: 800 }, locale: "zh-TW", timezoneId: "Asia/Taipei" },
  webServer: {
    command: "node src/server/main.ts",
    url: baseURL,
    reuseExistingServer: false,
    env: { UXT_PORT: port, UXT_DATA_DIR: join(temp, "data"), UXT_SECRETS_DIR: join(temp, "secrets"), ANTHROPIC_API_KEY: "" },
  },
});
