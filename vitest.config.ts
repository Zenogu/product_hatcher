import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** 會啟動 Chromium 的測試：同時開太多會互相拖到逾時，所以獨立一組並限制數量。 */
const BROWSER = ["tests/integration/browser/**/*.test.ts", "tests/integration/demo-site/**/*.test.ts", "tests/integration/**/browser.test.ts", "tests/live/fake/**/*.check.ts"];

export default defineConfig(({ mode }) => {
  const live = mode === "live";
  if (live && !(process.env.ANTHROPIC_API_KEY?.trim() && process.env.UXT_ALLOW_PAID === "1")) {
    console.error("沒有執行：test:live 會呼叫 Claude 並產生費用，必須同時設定 ANTHROPIC_API_KEY 與 UXT_ALLOW_PAID=1。");
    process.exit(1);
  }
  // 測試一律使用暫存資料夾，不碰正式資料；一般測試也拿不到真實金鑰。
  const temp = mkdtempSync(join(tmpdir(), "uxt-test-"));
  process.once("exit", () => rmSync(temp, { recursive: true, force: true }));
  return {
    root: fileURLToPath(new URL(".", import.meta.url)),
    envDir: false,
    test: {
      // 只放寬等待時間：電腦忙碌時，檔案與子程序測試可能超過預設的 5 秒。
      testTimeout: 15_000,
      ...(live ? { include: ["tests/live/**/*.test.ts"] } : { projects: [
        { extends: true as const, test: { name: "code", include: ["tests/{unit,integration}/**/*.test.ts"], exclude: BROWSER } },
        { extends: true as const, test: { name: "browser", include: BROWSER, globalSetup: "./scripts/browser-turn.mjs", hookTimeout: 90_000, maxWorkers: 2, sequence: { groupOrder: 1 } } },
      ] }),
      env: { UXT_DATA_DIR: join(temp, "data"), UXT_SECRETS_DIR: join(temp, "secrets"), ...(!live && { ANTHROPIC_API_KEY: "", UXT_ALLOW_PAID: "", UXT_MAX_USD: "" }) },
    },
  };
});
