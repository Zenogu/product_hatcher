import { existsSync } from "node:fs";
import { buildApp } from "./app.ts";
import { HOST, loadConfig } from "./config.ts";
import { StorageLockedError } from "./storage/index.ts";

const config = loadConfig();
const app = await buildApp({ config, logStream: process.stdout }).catch((error: unknown) => {
  if (!(error instanceof StorageLockedError)) throw error;
  console.error("\n無法啟動：本工具已經在另一個視窗執行。請使用已開啟的那一個，或先關閉它再試一次。");
  process.exit(1);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void app.close().then(() => process.exit(0)); });

try {
  await app.listen({ host: HOST, port: config.port, listenTextResolver: () => "listening" });
  console.log(`\n已啟動：http://${HOST}:${config.port}（按 Ctrl+C 停止）`);
  if (!existsSync(new URL("../../dist/web/index.html", import.meta.url))) console.log("還沒有網頁檔案，請先執行 npm run build，再重新啟動。");
} catch (error) {
  await app.close();
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
  console.error(`\n無法啟動：${config.port} 埠已被其他程式使用。請先關閉另一個本工具視窗，再試一次。`);
  process.exitCode = 1;
}
