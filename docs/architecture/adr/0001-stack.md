# ADR-0001：技術組合與本機啟動

狀態：採用（2026-12-24）

## 決定

全專案使用 **TypeScript**，一個 npm 套件、一個 Node 程序。

| 用途 | 選擇 | 版本 |
|---|---|---|
| 執行環境 | Node.js | 26（LTS），最低 26.0 |
| 後端 | Fastify ＋ `@fastify/static` | 5.12.10、11.0.0 |
| 前端 | React ＋ Vite | 19.3.1、8.4.6（`@vitejs/plugin-react` 6.4.0） |
| 瀏覽器控制 | Playwright | 1.66.1 |
| Claude | `@anthropic-ai/sdk` | 1.25.0 |
| 資料驗證 | Ajv ＋ `ajv-formats` | 8.20.0、3.0.1 |
| ZIP、文字差異 | fflate、diff | 0.8.4、10.0.1 |
| HTML／CSS／JS 檢查 | parse5、postcss、acorn | 8.1.1、8.5.35、8.19.2 |
| 型別、測試 | TypeScript、Vitest、`@playwright/test` | 7.1.2、5.1.2、1.66.1 |

版本鎖定為完整版號並提交 lockfile，因為瀏覽器版本會影響截圖與分組。

## 啟動方式

```powershell
npm ci
npx playwright install chromium
npm run build
npm start        # 啟動後開啟 http://127.0.0.1:4310
```

後端只綁定 `127.0.0.1`。Node 26 可直接執行只含可抹除語法的 TypeScript，後端因此不需建置；前端由 Vite 建置後交給後端提供。

## 為何這樣選

- 前端、後端、瀏覽器控制和離線報告共用同一份契約、座標與統計程式，不會兩邊各算一套。
- Playwright 與 Claude 都有官方 TypeScript 套件，本機已有 Node 與 npm。

| 沒選 | 原因 |
|---|---|
| Python 後端 | 圖表與雜湊規則要寫兩份，安裝也要兩套環境 |
| Next.js | 單機工具不需要伺服器端渲染 |
| Electron／安裝檔 | 體積與維護成本高，PRD 只要求本機網頁 |
| npm workspaces | 只有一個產品，多套件只增加設定 |
| WebSocket | 進度是單向推送，SSE 已足夠 |
| 前端路由與狀態套件 | 頁面少，先用 React 內建能力；真的不夠再由 Developer A 提出 |

代價：使用者要先安裝 Node 26，並下載一次 Chromium。

## 來源

版本取自 npm registry（2026-12-24 查詢）。相容性依據：[Playwright 系統需求](https://playwright.dev/docs/intro)（Node 22／24／26、Windows 11）、[Node 型別抹除](https://nodejs.org/api/typescript.html)、[Fastify 支援版本](https://fastify.dev/docs/latest/Reference/LTS/)（v5 支援 Node 26）、[Vite](https://vite.dev/guide/)、[Ajv 2020-12](https://ajv.js.org/json-schema.html)。
