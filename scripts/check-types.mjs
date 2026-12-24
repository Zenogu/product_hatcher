// 確認 src/shared/generated 與契約一致：在暫存資料夾重新產生並比較，不改動專案檔案。
import { execSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const current = "src/shared/generated", temp = mkdtempSync(join(tmpdir(), "uxt-types-"));
try {
  // 指令只寫在 package.json 一處，這裡只換掉輸出位置。
  const command = JSON.parse(readFileSync("package.json", "utf8")).scripts["contracts:types"].replace(current, `"${temp}"`);
  execSync(command, { stdio: "inherit" });
  const files = [...new Set([...readdirSync(current), ...readdirSync(temp)])];
  const read = (dir, file) => { try { return readFileSync(join(dir, file), "utf8"); } catch { return null; } };
  const stale = files.filter((file) => read(current, file) !== read(temp, file));
  if (!files.length || stale.length) {
    console.error(`型別與契約不一致，請執行 npm run contracts:types：\n${stale.join("\n")}`);
    process.exitCode = 1;
  } else console.log(`${files.length} 個型別檔與契約一致`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
