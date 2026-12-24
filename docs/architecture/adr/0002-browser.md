# ADR-0002：瀏覽器、固定尺寸與可見資訊

狀態：採用；定位策略須由 T07、T11 實測

## 決定

- 引擎：Playwright 1.66.1 隨附的 **Chromium**，以 `channel: "chromium"`（新版無頭模式）執行。不使用電腦上的 Chrome／Edge，它們會自動更新而讓結果改變。
- 視窗：**1280×800 CSS px，deviceScaleFactor 1**，淺色模式、`zh-TW`、`Asia/Taipei`。截圖只拍視窗，`scale: "css"`，所以截圖 1 px 等於 1 CSS px。
- 1280×800 的影像約 1,334 個視覺 token，低於官方標準級上限 1,568，不會被縮小，模型回傳的座標可直接使用。送圖時仍設 `transformations: { "oversized_image": "error" }`，避免日後默默縮圖。
- 每位 Persona 使用獨立的 BrowserContext。

## 模型看得到什麼

只有 [ModelObservation](../../../contracts/schemas/observation.schema.json) 與同一時刻的截圖。規則：

1. 收集器只列**目前視窗內、真的看得見**的元素：有面積、未被 `display`／`visibility`／`opacity: 0` 隱藏、未被其他元素完全蓋住。以多個取樣點做命中測試；開放的 shadow root 與 iframe 也要處理。
2. 文字只取畫面上顯示的字。純圖示按鈕的 `visibleLabel` 是 `null`，**不可**用 `aria-label`、`title`、`alt` 補上，否則 Persona 會知道畫面沒說的事。
3. 不提供連結目標、CSS selector、DOM、原始碼、網路紀錄或 console。
4. 不提供網址。截圖沒有網址列，路徑也可能透露頁面用途；網址只存在 Evidence。
5. 下拉選項在使用者點開後才提供。
6. 密碼欄的值永遠是 `null`；畫面上出現的已知機密先遮蔽再截圖、再送出。

## 如何操作

模型用 `elementId`；元素沒列出（例如 canvas）時才用截圖座標。`elementId` 只在當次觀察有效，由執行器記憶體對應，不外流。

點擊流程：重新確認元素仍可見可用 → 取可見範圍中心 → 命中測試 → `page.mouse.click(x, y)`。不使用 `locator.click()`，因為它會自動捲動，且不回報實際點擊位置。

## 網路界線

- 測試瀏覽器只能前往任務的 `allowedScope.origins`；子資源可照常載入。
- 一律封鎖本產品自己的連接埠（4310～4312）與 `file:`，避免受測網站操作本工具。專案網址、起始頁與允許網站填入這些位址時直接拒絕（R23）；其他主機名稱若解析到本機的這些連接埠，連線時擋下。唯一例外：該輪快照的 `target` 是修改版時，可連後端自己啟動的 4312；4310、4311 仍封鎖，也不得連回正式網站。
- 遇到登入、真人驗證就回報條件不足，不繞過。
- 下載一律取消；上傳檔案列為 `unsupported_interaction`。

## 沒選的方案

| 方案 | 原因 |
|---|---|
| Claude 官方 browser use 工具組 | 內含讀取無障礙樹、任意網址等能力，會帶出不可見資訊；停用後剩下的與自訂工具差不多，且不能設 `strict` |
| Playwright `ariaSnapshot` 直接給模型 | 會包含 `aria-label` 等看不見的名稱 |
| 只用截圖座標 | 小目標容易點歪，也難判斷是否為同一動作 |
| 整頁長截圖 | 使用者一次看不到整頁，座標也需另外換算 |

來源：[Claude 影像限制](https://platform.claude.com/docs/en/build-with-claude/vision)、[座標與縮圖](https://platform.claude.com/docs/en/build-with-claude/vision-coordinates)、[browser use 工具](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool)、[Playwright 瀏覽器](https://playwright.dev/docs/browsers)、[可操作性檢查](https://playwright.dev/docs/actionability)。
