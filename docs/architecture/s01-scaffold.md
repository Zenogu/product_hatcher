# S01 專案骨架指示

目標：讓 T05、T06 開始時不必再改共用設定。不實作產品功能。

## 建立

1. 根目錄 `package.json`（`private`、`type: "module"`、`engines.node: ">=26"`），以 `npm install --save-exact` 安裝 [ADR-0001](adr/0001-stack.md) 的版本，另加開發套件 `json-schema-to-typescript@16.0.0`、`@types/node@26.6.12`、`@types/react@19.3.4`、`@types/react-dom@19.3.0`。提交 `package-lock.json`。
2. [目錄文件](directories.md)的 `src/`、`tests/`、`demo-site/` 結構；空目錄放一個有用途說明的 `index.ts`。
3. `src/server/app.ts`：建立 Fastify、固定錯誤格式、`Host`／`Origin`／標頭檢查，並註冊全部路由檔。未實作的端點暫時不註冊，由各任務在自己的路由檔加入。
4. `src/shared/derive.ts` 與 `chart-data.ts`：移植 `derive.mjs`，並以契約範例測試兩者輸出相同。前端需要雜湊時使用後端回傳值，不要把 `node:crypto` 打包進網頁；`chart-data.ts` 不得依賴 Node。
   `previewPage`、`siteUrl`、`effectiveOrigins`、`isProductAddress`、`revisionTestCheck`、`runSummary` 與兩個顯示名稱函式也在 `derive.mjs`，一併移植；`validate.mjs` 第 8 段的對應表可直接當測試案例。
5. 最小首頁與 `GET /api/v1/settings`，證明前後端可連通。
6. `.gitignore`：`node_modules/`、`dist/`、`test-results/`、`playwright-report/`、`.env*`。`.gitattributes`：`* text=auto eol=lf`、`*.png binary`。

`contracts/` 保有自己的 `package.json`，不改為 workspace。

## 設定重點

- `tsconfig.json`：`strict`、`noEmit`、`module: "nodenext"`、`target: "esnext"`、`erasableSyntaxOnly`、`verbatimModuleSyntax`、`allowImportingTsExtensions`。後端直接由 Node 執行，不能用 `enum`、參數屬性，匯入要寫 `.ts`。前端另用一份含 `jsx` 與 `dom` 的設定。
- Vite 的 `root` 設為 `src/web`、輸出到 `dist/web`；`/api` 代理到 4310，並改寫 `Origin` 以符合檢查。另有一份設定把 `src/report` 建成單一非模組程式檔，供離線報告內嵌。
- **Vitest 要有獨立的 `vitest.config.ts`，`root` 為專案根目錄**；否則會沿用 Vite 的 `root` 而找不到測試（已實際遇到）。
- Playwright 測試用 `channel: "chromium"`、1280×800。

## 指令

| 指令 | 內容 |
|---|---|
| `npm run dev` | 後端 `node --watch src/server/main.ts` ＋ Vite（一支小型 Node 啟動檔即可，不加套件） |
| `npm run build`／`npm start` | 建置前端與離線報告／啟動產品 |
| `npm run contracts:types` | `json2ts -i contracts/schemas -o src/shared/generated --cwd contracts/schemas --unreachableDefinitions --maxItems=-1`；少了第一個參數，api、change、common 的型別會是空的。第二個參數讓型別不檢查陣列長度上限，由執行時的契約驗證把關 |
| `npm run contracts:check` | `npm --prefix contracts run validate` 與 `check:docs` |
| `npm run typecheck` | `tsc` 檢查前後端兩份設定 |
| `npm test` | Vitest（單元與整合） |
| `npm run test:e2e` | Playwright |
| `npm run check` | 上述檢查全部執行，不含付費呼叫 |

會呼叫 Claude 的測試一律另立 `npm run test:live`，需同時有金鑰與 `UXT_ALLOW_PAID=1` 才執行，不納入 `check`。

第一版不加 ESLint／Prettier；型別檢查與測試已涵蓋主要風險。

## 完成條件

- 全新複製後依 ADR-0001 的步驟可啟動並看到首頁；Orca 未執行。
- `npm run check` 通過；重新產生型別後 `git diff` 為空。
- 只綁定 `127.0.0.1`；缺少標頭或 `Host` 不符的請求被拒絕（有測試）。
