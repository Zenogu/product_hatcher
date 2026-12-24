// 把前端原始碼連同測試專用入口打包在記憶體裡，不寫進 dist/。
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build, type Rolldown } from "vite";

export async function bundle(entry: string): Promise<{ js: string; css: string }> {
  const result = await build({
    configFile: false, envDir: false, logLevel: "error", plugins: [react()],
    // 用開發版 React，元件用法有問題時主控台會出現警告。
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    build: { write: false, lib: { entry: fileURLToPath(new URL(entry, import.meta.url)), formats: ["iife"], name: "UxtTest", fileName: () => "test.js", cssFileName: "test" } },
  });
  const files = (result as Rolldown.RolldownOutput[]).flatMap((r) => r.output);
  const js = files.find((f) => f.type === "chunk"), css = files.find((f) => f.fileName.endsWith(".css"));
  return { js: js?.type === "chunk" ? js.code : "", css: css?.type === "asset" ? String(css.source) : "" };
}
