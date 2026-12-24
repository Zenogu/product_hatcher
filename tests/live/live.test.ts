// 會呼叫 Claude 並產生費用。只由 npm run test:live 執行；先看 docs/ai/live-check.md。
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { captureScreens } from "./pages.ts";
import { printNow, runLiveCheck } from "./run.ts";

test("Claude 最小能力實測", { timeout: 60 * 60_000, retry: 0 }, async ({ signal }) => {
  const outDir = join(fileURLToPath(new URL("./results/", import.meta.url)), new Date().toISOString().replace(/[:.]/g, "-"));
  const report = await runLiveCheck({ screens: await captureScreens(), env: process.env, outDir, signal });
  printNow(`結果已存到 ${outDir}`);
  // 模型答錯是要記錄的結果，不算測試失敗；沒有跑完才算。
  expect(report.status, report.stopReason ?? "有項目沒有完成，請看 summary.md").toBe("completed");
});
