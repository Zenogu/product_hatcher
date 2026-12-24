# AI 易用性測試輔助工具

在自己電腦上執行的網頁工具。給它一個網址和幾句簡介，AI 會扮演六位不同的使用者實際操作網站，再整理成附有畫面的報告。畫面左上角的名稱是 ProdVigator。

可以做到：檢查網址、產生六位模擬使用者與 3 到 5 個測試任務、執行測試、查看問題與點擊圖、匯出離線報告，以及選用的「修改網頁副本再重測」。

> **目前狀態：第一版功能已完成，但尚未用真實 Claude 驗證。** 所有功能都用本機的假 Claude 測過，逐項結果見[驗收紀錄](docs/acceptance.md)。AI 的品質、一輪要花多少錢、多少時間，都還沒有實測數字。

- [使用指南](docs/guide/使用指南.md)：從建立專案到匯出報告，一步一步說明
- [限制與安全](docs/guide/限制與安全.md)：費用、哪些資料會送給 Claude、資料放在哪裡、已知限制。**第一次測試前請先看**

## 需要先準備

- Windows 11。
- [Node.js](https://nodejs.org/) 26 以上：執行本工具的程式，會一起裝好安裝工具 npm。
- Claude API 金鑰：讓本工具使用你的 Claude 帳號的一串密碼，從 [Claude 主控台](https://platform.claude.com/)取得。沒有金鑰也能啟動、檢查網址，但不能產生人設與測試。**使用 Claude 的費用由你的帳號支付。**

## 安裝

1. 把本工具的資料夾放到電腦上。如果是 ZIP 檔，要先解壓縮。
2. 在檔案總管開啟這個資料夾（看得到 `package.json` 的那一層），在空白處按右鍵，選「在終端機中開啟」。這個輸入指令的視窗叫 PowerShell。
3. 依序執行下面四行，每一行完成後再輸入下一行：

```powershell
node -v
npm ci
npx playwright install chromium
npm run build
```

| 指令 | 作用 | 正常會看到 |
|---|---|---|
| `node -v` | 確認 Node.js 版本 | `v26` 開頭，或更大的數字 |
| `npm ci` | 下載需要的套件 | `added … packages` |
| `npx playwright install chromium` | 下載測試專用的瀏覽器，不影響你平常用的瀏覽器 | 下載進度跑完，沒有錯誤；已經裝過時可能沒有訊息 |
| `npm run build` | 產生網頁檔案 | 兩次 `✓ built in …` |

出現「**因為這個系統上已停用指令碼執行**」（`running scripts is disabled`）？這是 Windows 的預設保護。把指令開頭的 `npm` 改成 `npm.cmd`、`npx` 改成 `npx.cmd` 就能執行，例如 `npm.cmd ci`，之後的指令也一樣。不必更改系統設定。

## 啟動與停止

```powershell
npm start
```

看到「已啟動」後，用瀏覽器開啟 <http://127.0.0.1:4310>。只有這台電腦連得到。沒有 `.env` 時會多一行 `.env not found. Continuing without it.`，這是正常的。

使用期間不要關閉這個視窗。要停止時，在視窗裡按 `Ctrl+C`；如果詢問是否要終止批次工作，輸入 `Y` 再按 Enter。測試途中停止本工具，那一輪會中斷，而且不能接續。

## 設定 Claude 金鑰

兩種方式選一種即可：

| 方式 | 做法 | 存在哪裡 |
|---|---|---|
| **在畫面輸入（建議）** | 開啟「Claude 設定」，貼上金鑰，按「驗證並儲存」。會先向 Claude 確認金鑰有效 | 加密存在這台電腦，只有同一個 Windows 帳號能解開 |
| 寫在 `.env` 檔 | 執行下面兩行，在 `ANTHROPIC_API_KEY=` 後面貼上金鑰、存檔，再重新啟動 | 未加密的文字檔，留在本工具的資料夾；不會被 git 收錄 |

```powershell
Copy-Item .env.example .env
notepad .env
```

同時有好幾組時，優先順序是：**電腦的環境變數 → `.env` → 畫面輸入**。環境變數是 Windows 給所有程式共用的設定；如果其他工具設定過 `ANTHROPIC_API_KEY`，本工具會直接使用它。來自前兩者的金鑰不能在畫面更換，也不會先驗證，畫面會標示「尚未驗證是否有效」。

不要把金鑰貼到其他檔案、截圖或訊息裡。

## 更新

1. 按 `Ctrl+C` 停止本工具。
2. 建議先[備份資料](docs/guide/限制與安全.md#備份)。
3. 換成新版的檔案。專案與報告不在這個資料夾，不會被蓋掉；如果有 `.env`，請保留。
4. 重新執行 `npm ci`、`npx playwright install chromium`、`npm run build`，再啟動。

## 疑難排解

| 看到什麼 | 怎麼處理 |
|---|---|
| 已停用指令碼執行 | 改用 `npm.cmd`、`npx.cmd`，見上方「安裝」 |
| 找不到 `node` 或 `npm` | 安裝 Node.js 後，關閉 PowerShell 再重新開啟 |
| 找不到 `package.json` | 開錯資料夾；要在看得到 `package.json` 的那一層執行 |
| 本工具已經在另一個視窗執行 | 用已經開啟的那一個，或先把它停止 |
| 4310 埠已被其他程式使用 | 先關閉另一個本工具視窗。仍然不行時，可在 `.env` 加一行 `UXT_PORT=4320`，再依啟動時顯示的網址開啟 |
| 還沒有網頁檔案 | 執行 `npm run build`，再重新啟動 |
| 測試瀏覽器「尚未就緒」 | 執行 `npx playwright install chromium`，再重新啟動 |
| 瀏覽器打不開 `127.0.0.1:4310` | 確認啟動的視窗還開著，而且有顯示「已啟動」 |
| 金鑰沒有通過驗證 | 確認完整複製、帳號有權限。顯示「連不上 Claude」則是網路問題 |

操作途中的問題，見[使用指南的常見問題](docs/guide/使用指南.md#常見問題)。

## 開發與測試

| 指令 | 用途 |
|---|---|
| `npm run dev` | 開發模式：改檔後自動更新，網址會顯示在視窗裡 |
| `npm run check` | 執行全部檢查，最後列出每一項通過或失敗；不會呼叫 Claude |
| `npm test` | 程式測試，包含會開瀏覽器的部分 |
| `npm run test:code`／`npm run test:browser` | 只跑不開瀏覽器／會開瀏覽器的程式測試 |
| `npm run test:e2e` | 用真正的瀏覽器測試畫面，要先執行 `npm run build` |
| `npm run typecheck` | 型別檢查 |
| `npm run contracts:check` | 檢查 `contracts/` 的格式、範例與文件 |
| `npm run contracts:types` | 契約改變後，重新產生 `src/shared/generated/` |
| `npm run test:live` | **會呼叫真實 Claude 並產生費用，執行後不會再問一次。** 先讀 [Claude 最小能力實測](docs/ai/live-check.md) |
| `npm run eval:live` | 用真實 Claude 評估 AI 判斷品質，**同樣會產生費用，執行後不會再問一次。** 先讀 [語意評估](docs/ai/evaluation.md) |

除了 `test:live` 與 `eval:live`，測試都使用假的 Claude、暫存資料夾和臨時的埠，不會動到你的資料。同一台電腦有多份瀏覽器測試時會自動排隊。

設計與分工說明在 [docs/architecture/](docs/architecture/README.md)。
