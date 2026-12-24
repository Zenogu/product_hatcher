// 同時執行彼此獨立的檢查；同一列內依序執行（畫面測試需要先建置）。
// 會開瀏覽器的檢查一次只跑一項；同一台電腦有好幾份檢查同時進行時，也會輪流，避免互相拖到逾時。
// 任何一項失敗，整體就失敗，最後列出每一項的結果。
import { spawn } from "node:child_process";
import { createServer } from "node:net";

const LANES = [["contracts:check"], ["contracts:types:check"], ["typecheck"], ["test:code"], ["build", "test:browser", "test:e2e"]];
const BROWSER = ["test:browser", "test:e2e"];

/** 用具名管道當作鎖：程序結束或當掉時，系統會自動釋放。只有 Windows 需要（產品的支援平台）。 */
async function browserTurn() {
  if (process.platform !== "win32") return () => {};
  for (let waited = false; ; waited = true) {
    const server = createServer();
    const held = await new Promise((resolve, reject) => {
      server.once("error", (error) => (error.code === "EADDRINUSE" ? resolve(false) : reject(error)));
      server.listen("\\\\.\\pipe\\ux-agent-tester-check", () => resolve(true));
    });
    if (held) return () => server.close();
    if (!waited) console.log("另一份檢查正在使用瀏覽器，排隊等候中……");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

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
    const blocker = done.find((r) => !r.ok && !BROWSER.includes(r.name));
    if (blocker) { done.push({ name, ok: false, note: `沒有執行，因為 ${blocker.name} 失敗` }); continue; }
    const release = BROWSER.includes(name) ? await browserTurn() : null;
    try { done.push(await run(name)); } finally { release?.(); }
  }
  return done;
}));

console.log("\n===== 總結 =====");
for (const { name, ok, note } of results.flat()) console.log(`${ok ? "通過" : "失敗"}  ${name}（${note}）`);
if (results.flat().some((r) => !r.ok)) process.exitCode = 1;
