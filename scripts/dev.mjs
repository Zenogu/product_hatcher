// 開發模式：後端（改檔自動重啟）＋ Vite。任一個結束，另一個也一起關閉。
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "vite";

const backend = spawn(process.execPath, ["--watch", "src/server/main.ts"], { stdio: "inherit" });
let vite, stopping = false;

async function stop(code) {
  if (stopping) return;
  stopping = true;
  // node --watch 底下還有一個子程序；Windows 必須連同整棵程序樹一起關閉。
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(backend.pid), "/T", "/F"], { stdio: "ignore" });
  else backend.kill();
  await vite?.close();
  process.exit(code);
}
backend.on("exit", (code) => stop(code ?? 1));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

try {
  vite = await createServer({ configFile: "vite.config.ts" });
  await vite.listen();
  console.log("\n開發用網頁：");
  vite.printUrls();
} catch (error) {
  console.error(error);
  await stop(1);
}
