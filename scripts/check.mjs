// 同時執行彼此獨立的檢查；同一列內依序執行（瀏覽器測試需要先建置）。
// 任何一項失敗，整體就失敗，最後列出每一項的結果。
import { spawn } from "node:child_process";

const LANES = [["contracts:check"], ["contracts:types:check"], ["typecheck"], ["test"], ["build", "test:e2e"]];

const run = (name) => new Promise((resolve) => {
  const started = Date.now(), chunks = [];
  const child = spawn(`npm run ${name}`, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  child.stderr.on("data", (chunk) => chunks.push(chunk));
  child.on("error", (error) => chunks.push(Buffer.from(String(error))));
  child.on("close", (code) => {
    const result = { name, ok: code === 0, note: `${((Date.now() - started) / 1000).toFixed(1)} 秒` };
    console.log(`\n===== ${name}：${result.ok ? "通過" : "失敗"}（${result.note}） =====\n${Buffer.concat(chunks).toString().trim()}`);
    resolve(result);
  });
});

const results = await Promise.all(LANES.map(async (lane) => {
  const done = [];
  for (const name of lane) {
    const blocker = done.find((r) => !r.ok);
    done.push(blocker ? { name, ok: false, note: `沒有執行，因為 ${blocker.name} 失敗` } : await run(name));
  }
  return done;
}));

console.log("\n===== 總結 =====");
for (const { name, ok, note } of results.flat()) console.log(`${ok ? "通過" : "失敗"}  ${name}（${note}）`);
if (results.flat().some((r) => !r.ok)) process.exitCode = 1;
