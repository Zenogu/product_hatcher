// 離線報告：建成單一、非模組的程式檔，之後內嵌進 report.html（ADR-0004）。
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL("src/report", import.meta.url)),
  envDir: false,
  plugins: [react()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "../../dist/report",
    emptyOutDir: true,
    lib: { entry: "main.tsx", formats: ["iife"], name: "UxtReport", fileName: () => "report.js", cssFileName: "report" },
  },
});
