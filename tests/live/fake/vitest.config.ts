// 以本機假伺服器測試實測程式：npx vitest run --config tests/live/fake/vitest.config.ts
// 檔名用 *.check.ts，才不會被付費的 npm run test:live（*.test.ts）一起執行。
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  envDir: false,
  test: { include: ["tests/live/fake/**/*.check.ts"], testTimeout: 30_000, hookTimeout: 90_000, env: { ANTHROPIC_API_KEY: "", UXT_ALLOW_PAID: "", UXT_MAX_USD: "" } },
});
