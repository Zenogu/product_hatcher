# AI 易用性測試輔助工具

在自己電腦上執行的網頁工具：給它一個網址和幾句簡介，由 AI 扮演六位不同的使用者去操作網站，再整理成報告。

**目前只有專案骨架。** 可以啟動並看到首頁與這台電腦的狀態，但還不能新增專案、測試網站或產生報告；畫面上會標示「尚未開放」。

## 需要先安裝

- Windows 11
- [Node.js](https://nodejs.org/) 26 以上（安裝時會一起裝好 npm）。在 PowerShell 輸入 `node -v` 可以查看版本。

## 安裝

在這個資料夾開啟 PowerShell，依序執行：

```powershell
npm ci
npx playwright install chromium
npm run build
```

第二行會下載測試專用的瀏覽器，只需要做一次，不會影響你平常用的瀏覽器。

## 設定 Claude 金鑰（選用）

目前的功能不需要金鑰。要先準備好的話：

```powershell
Copy-Item .env.example .env
notepad .env
```

在 `ANTHROPIC_API_KEY=` 後面貼上金鑰、存檔，再重新啟動。`.env` 只留在你的電腦，不會被 git 收錄；請不要把金鑰貼到其他檔案。沒有 `.env` 也能正常啟動。如果電腦的環境變數已經有同名設定，會優先使用環境變數。

## 啟動與停止

```powershell
npm start
```

看到「已啟動」後，用瀏覽器開啟 <http://127.0.0.1:4310>。只有這台電腦連得到。

要停止時，回到同一個 PowerShell 視窗按 `Ctrl+C`。更新程式後，請重新執行 `npm ci` 和 `npm run build` 再啟動。

如果顯示「4310 埠已被其他程式使用」，通常是另一個視窗已經啟動了本工具，先關閉那一個即可。

## 開發與測試

| 指令 | 用途 |
|---|---|
| `npm run dev` | 開發模式：改檔後自動更新，網址會顯示在視窗裡 |
| `npm run check` | 執行全部檢查，最後列出每一項通過或失敗；不會呼叫 Claude |
| `npm test` | 程式測試 |
| `npm run test:e2e` | 用真正的瀏覽器測試，要先執行 `npm run build` |
| `npm run typecheck` | 型別檢查 |
| `npm run contracts:check` | 檢查 `contracts/` 的格式、範例與文件 |
| `npm run contracts:types` | 契約改變後，重新產生 `src/shared/generated/` |
| `npm run test:live` | **會呼叫 Claude 並產生費用**；必須同時有金鑰與 `UXT_ALLOW_PAID=1`，否則不執行。目前還沒有這類測試 |

測試使用暫存資料夾和臨時的埠，不會動到你的資料，也不會影響正在執行的工具。

設計與分工說明在 [docs/architecture/](docs/architecture/README.md)。
