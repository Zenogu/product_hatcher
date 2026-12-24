import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backend = `http://127.0.0.1:${process.env.UXT_PORT || 4310}`;

export default defineConfig({
  root: fileURLToPath(new URL("src/web", import.meta.url)),
  envDir: false, // 前端不需要環境變數；不讀 .env，金鑰就不可能被打包
  plugins: [react()],
  build: { outDir: "../../dist/web", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: backend,
        changeOrigin: true,
        // 後端只接受自己的來源。只改寫開發頁面送出的請求，其他網站的 Origin 保持原樣讓後端擋下。
        configure: (proxy) => proxy.on("proxyReq", (out, request) => {
          if (request.headers.origin === `http://${request.headers.host}`) out.setHeader("origin", backend);
        }),
      },
    },
  },
});
