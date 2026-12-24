# 畫面規格

檔名皆在 [`wireframes/`](wireframes/index.html)。「資料」欄寫契約欄位；端點名稱見 [`endpoints.v1.json`](../../contracts/api/endpoints.v1.json)。補齊欄位的理由見[決策 0003](../decisions/0003-ux-contract-gaps.md)。

## 共通狀態

| 狀態 | 規則 |
|---|---|
| 載入 | 首次讀取用灰色區塊佔位；產生、檢查、分析用轉圈加一句說明。不顯示估計時間 |
| 錯誤 | 發生在頁面層級時，標題下方顯示紅色或黃色提示；欄位錯誤顯示在欄位下，並把焦點移到第一個錯誤 |
| 可重試 | 錯誤的 `retryable` 為真才顯示「再試一次」 |
| 停用 | 按鈕變灰並在旁邊寫原因；送出中停用，避免重複送出 |
| 版本衝突 | 不覆蓋、不自動重送；提示載入最新內容（`persona-conflict`，任務與計畫相同） |
| 找不到資料 | 顯示「找不到這筆資料」與「回到所有專案」 |
| 無法寫入 | 顯示「無法寫入本機資料，請檢查磁碟空間與權限」，保留使用者已輸入的內容 |
| 讀取失敗 | 本機服務沒有回應時，保留最後內容並顯示重新連線，樣式同 `run-disconnected` |
| 時間 | 契約為 UTC，畫面換成電腦所在時區 |

## 1. Claude 設定（新畫面）

`key-new`、`key-checking`、`key-rejected`、`key-offline`、`key-saved`、`key-env`、`key-delete`

- **用途**：首次輸入金鑰，說明哪些內容會送到 Claude API；之後管理金鑰與測試帳號。
- **設計來源**：設計圖沒有。沿用編號卡片、膠囊按鈕、黃色提醒。

| 欄位／資訊 | 資料 |
|---|---|
| API 金鑰（10～500 字，遮住輸入） | `setApiKeyRequest.apiKey` |
| 狀態、來源 | `settings.apiKeyConfigured`、`apiKeySource` |
| 使用模型、是否實測 | `settings.modelId`、`modelVerification` |
| 測試瀏覽器 | `settings.browserReady` |
| 測試帳號名稱 | `credentialList.items[].label` |

| 按鈕 | 行為 |
|---|---|
| 驗證並儲存 | `setApiKey`；成功到專案清單 |
| 之後再設定 | 略過，產生人設前會再次提醒 |
| 更換、移除金鑰 | `setApiKey`、`deleteApiKey`；移除前確認 |
| 新增、刪除測試帳號 | `createCredential`、`deleteCredential`；刪除前確認 |

| 狀態 | 畫面 |
|---|---|
| 空 | `key-new`；欄位空白時停用「驗證並儲存」 |
| 載入 | `key-checking` |
| 錯誤 | 金鑰無效 `key-rejected`；連不上 `key-offline`。兩者都明說尚未儲存，且不把輸入內容寫回畫面 |
| 停用 | `key-env`：來源是電腦環境時，不能在此更換或移除 |

## 2. 所有專案與專案總覽

`projects-empty`、`projects`、`overview`、`project-rename`

- **用途**：開啟專案、查看目前設定與歷次測試。
- **保留**：新增專案、專案名稱區。**移除**：產品階段、團隊與決策資訊。**修改**：總覽改放設定摘要與歷次測試。

| 資訊 | 資料 |
|---|---|
| 清單 | `projectList.items[]` 的 `name`、`url`、`summary`；`name` 為 null 時顯示網址主機名稱 |
| 目前設定 | `project`、`personaSetView`、`taskSpecView` 的版本與狀態 |
| 歷次測試 | `runList.items[]` 的 `createdAt`、`status`、`analysisStatus`、`target`、`baseRunId`、`completeness`、`counts`、`needsReviewCount`、`issueCount` |
| 修改紀錄 | `changeHistory.items[]` 的計畫與 `revisions[]`；`testRunIds` 連到測過該版的報告 |

「改名」開啟 `project-rename`，呼叫 `renameProject`；留空送出 null。改名不影響已確認的內容。`issueCount` 為 null 時顯示「尚未分析」，不可顯示 0。第一版不提供刪除，也不顯示停用的刪除按鈕。

按鈕：「開啟」進專案；「看報告」進該輪；「準備重新測試」到 `retest`。空：`projects-empty`；總覽沒有測試時顯示「還沒有測試」。執行中的一輪顯示「測試中」與「看進度」。「準備重新測試」在人設或任務未確認、或已有一輪執行時停用。

## 3. 網址與簡介

`project-new`、`project-new-filled`、`project-new-invalid`、`project-new-nokey`

| 設計圖「上傳你的產品介面」 | 處理 |
|---|---|
| 編號 1、2 的兩張卡、簡介大文字框、右側確認卡 | 保留 |
| 上傳 HTML、Figma 連結、檔案清單 | 移除 |
| 「產品介面」 | 改為受測網址 |
| 「可以寫這些」勾選標籤 | 改為一般提示，不自動判斷是否寫到 |
| 500 字上限 | 改為契約的 4,000 字，接近上限才顯示字數 |
| 「建立測試計畫」「暫存」 | 改為「檢查網址」；移除暫存 |

欄位：網址 `project.url`（http 或 https，不含帳號密碼）、簡介 `project.summary`（1～4,000 字），兩者必填；專案名稱 `project.name`（60 字）選填。網址指向本產品自己的位址時，顯示欄位錯誤「不能測試本工具自己的網址」。

「檢查網址」依序呼叫 `createProject`（既有專案為 `updateProject`）與 `checkAccess`。既有專案已確認過時，送出前提醒「人設與任務要重新確認」。

空：`project-new`，主要按鈕停用。錯誤：`project-new-invalid`。沒有金鑰：`project-new-nokey`，仍可檢查網址。

## 4. 網址檢查與存取條件（新畫面）

`access-checking`、`access-ok`、`access-unreachable`、`access-login`、`access-denied`、`access-human`、`access-login-form`、`access-data-form`

| `accessCheck.status` | 畫面 | 主要動作 |
|---|---|---|
| `reachable` | `access-ok` | 產生人設 |
| `unreachable` | `access-unreachable` | 再檢查一次 |
| `login_required` | `access-login` | 提供測試帳號 |
| `access_denied` | `access-denied` | 再檢查一次 |
| `human_verification_required` | `access-human` | 修改網址 |

其他資料：`accessCheck.message`、`checkedAt`、`finalUrl`；截圖用 `getAccessScreenshot`，沒有圖片時隱藏該卡片。

- 起始頁本身就要登入：第一版不支援（[決策 0006](../decisions/0006-login-start-page-and-moving-pages.md)）。說明原因，建議改用公開頁面當起始頁；不可暗示補上帳號就能產生人設。只有部分任務要登入時不受影響。
- 登入條件：先 `createCredential`，再以 `updateProject` 把 `credentialRef` 與說明寫入 `accessConditions`（`login`）。儲存後重新檢查網址。
- 資料條件：`accessConditions` 的 `test_data` 或 `other`，只有說明文字。
- 只有「可以開啟」能產生人設。這五種結果都不寫成網站的易用性問題。
- 產生人設時若重新遇到登入、拒絕或連線問題，回到對應畫面。
- 缺少資料要到產生任務後才能判斷，在 `task-draft` 提醒，並由 `reviewItems[].taskId` 說明是哪個任務。

## 5. 受測人設（確認點一）

`persona-loading`、`persona-error`、`persona-draft`、`persona-edit`、`persona-conflict`、`persona-confirmed`、`persona-reedit`、`persona-similar`、`persona-regenerate`

| 設計圖 | 處理 |
|---|---|
| 兩欄人設卡、鉛筆按鈕、灰底引用區、右側確認卡 | 保留 |
| 「AI 觀察・待真人確認」虛線標籤 | 改為「AI 模擬」 |
| 已校準／未校準、進度條、來源檔案、出處 | 移除 |
| 新增人設、匯入資料庫 | 移除；固定六位 |
| 年齡、性別、照片、生活情境、手機熟悉度 | 移除；改為三個程度標籤，頭像改為序號 |
| 彈窗 | 保留版型，用於編輯 |
| 「開始內測」 | 改為「確認並產生任務」 |

| 欄位 | 資料與限制 |
|---|---|
| 名稱、目標 | `name`（200 字）、`goal`（4,000 字） |
| 產品熟悉度、操作經驗、探索耐心 | `productFamiliarity`、`operationExperience`、`explorationPatience`：低、中、高 |
| 做事方式（六個選單） | `strategy` 的 `scanScope`、`entryPreference`、`labelMatching`、`switchAfter`、`giveUpAfter`、`reviewBeforeSubmit`；選項文字用 [persona-strategy.v1.json](../../contracts/catalog/persona-strategy.v1.json) 的 `label` |
| 做事方式說明 | `strategySummary`；卡片顯示這段文字，不送給操作的 AI |
| 差異檢查 | `personaSetView.diversity`；未通過時顯示 `persona-similar`，停用確認 |
| AI 做的假設 | `assumptions[]`；沒有就不顯示這張卡 |

| 按鈕 | 行為 |
|---|---|
| 產生人設、再試一次、全部重新產生 | `generatePersonas`；帶 `baseVersion`。已有內容時先顯示 `persona-regenerate`：會取代目前版本、修改不會帶過去；失敗時保留原版本 |
| 儲存 | `savePersonas`，帶目前版本 |
| 確認並產生任務 | `confirmPersonas` 成功後才呼叫 `generateTasks`；任務失敗時人設仍是已確認 |
| 修改人設 | 先顯示 `persona-reedit` |

改了六個選單而沒改說明時，提醒使用者一併核對說明。六位未到齊時不顯示草稿。

## 6. 測試任務說明書（確認點二，新畫面）

`task-loading`、`task-error`、`task-draft`、`task-edit`、`task-edit-invalid`、`task-review`、`task-confirmed`、`task-reedit`、`task-nocred`、`task-regenerate`、`start-busy`

設計圖只有報告旁的「測試計畫」小卡；保留標題加欄位的閱讀方式，擴成每個任務一張卡。移除目標族群、真人樣本、複測門檻。

| 欄位 | 資料 | 限制 |
|---|---|---|
| 名稱、目標 | `name`、`goal` | 提醒不寫入口或步驟 |
| 適用人設 | `personaScope` | 固定六位，不能改 |
| 起始網址 | `startConditions.startUrl` | 必須在可以操作的網站內 |
| 開始時的瀏覽器 | `session` | 全新／接續前一個任務；第一個任務只能全新 |
| 登入狀態 | `login`、`credentialRef` | 選「要先登入」時出現測試帳號選單；沒選也能儲存草稿，但不能確認（`task-nocred`） |
| 給 AI 用的資料 | `availableData[]` | 例如要查的書名；提醒不寫帳號密碼 |
| 需要的資料 | `requiredData[]` | 最多 10 項 |
| 要先完成的任務 | `prerequisiteTaskIds[]` | 只列前面的任務 |
| 成功條件 | `successCriteria[].description`、`check`、`expected` | 1～5 項；選「指定文字」時多一個必填文字欄 |
| 操作上限 | `maxActions` | 1～200，預設 30 |
| 連續無進展 | `noProgressLimit` | 2～20，預設 4 |
| 可以操作的網站、說明 | `allowedScope.origins[]`、`description` | 1～10 個 |
| 停止邊界 | `stopBoundaries[].description`、`blockedLabels[]` | 可留空，最多 10 項 |
| 缺少條件時 | `missingConditionHandling` | 必填 |

提醒來自 `reviewItems[]`，依 `taskId` 放在該任務卡片內：

| `kind` | 標題 | 能否確認 |
|---|---|---|
| `missing_condition` | 可能缺少條件 | 可以 |
| `missing_credential` | 還沒有選測試帳號 | **不可以** |
| `leak_risk` | 目標可能透露答案 | 可以 |
| `strategy_limit_conflict` | 有人設的做事方式來不及生效 | 可以 |

新增測試帳號會改變專案設定，人設要再確認一次；內容保留，畫面要先說明。

| 按鈕 | 行為 |
|---|---|
| 重新產生 | 先顯示 `task-regenerate`，再以 `baseVersion` 呼叫 `generateTasks` |
| 新增任務 | 滿 5 個時停用 |
| 刪除任務 | 剩 3 個時停用；是其他任務的前置時，先提醒 |
| 上移、下移 | 放在「編輯」左側，改變執行順序；線框未畫 |
| 儲存 | `saveTasks` |
| 確認說明書 | `confirmTasks`，停在 `task-confirmed` |
| 開始測試 | `createRun`，`limits` 為空表示用預設 |
| 沿用這些任務 | `saveTasks`，改依新版人設，再確認一次 |

- 開始測試的卡片必須看得到：會送到 Claude API 的內容、費用由使用者支付、總次數（6 × 任務數）、可隨時停止。
- 錯誤：`task-error`、`task-edit-invalid`；已有一輪執行：`start-busy`；沒有金鑰：連到設定頁。

## 7. 執行與停止

`run-running`、`run-disconnected`、`run-stop`、`run-stopping`、`run-stopped`、`run-failed`、`run-interrupted`

| 設計圖「AI 內測進行中」 | 處理 |
|---|---|
| 大字時間、停止按鈕、分段進度、橘色進行中卡 | 保留 |
| 大約還要幾分鐘 | 移除，改為已經過時間 |
| 每位人設一列 | 改為人設 × 任務表，因為任務有 3～5 個 |
| 「放聲思考」 | 改為實際操作紀錄 |
| 「卡住幾處」 | 移除；問題只在分析後出現 |
| 對話 | 移除 |

| 資訊 | 資料 |
|---|---|
| 階段 | `progress.stage`：準備中、檢查起始條件、正在操作、正在判定結果、停止中、已結束 |
| 目前人設與任務 | `currentAttemptId` 對應 `attempts[]` |
| 操作次數 | `currentActionCount`、`currentMaxActions` |
| 總進度 | `progress.counts`；總數 = `attempts` 筆數 |
| 已經過 | `run.startedAt` 到現在，只代表系統執行時間 |
| 最近操作 | `action.recorded` 的 `kind`、`target.label`、`status`、`stateChanged` |

**停止**

1. `run-running` 按「停止測試」，開啟 `run-stop`，說明會保留、中斷與未執行的數量。
2. 確認後呼叫 `stopRun`，立刻進入 `run-stopping`，按鈕停用，不再顯示新的操作。
3. 收到 `stopped` 才顯示 `run-stopped`。開啟彈窗期間測試若已結束，關閉彈窗並顯示結果。
4. 只提供「看部分報告」，不自動分析。

| 狀態 | 規則 |
|---|---|
| 跑完 | 自動到 `report-analyzing`；人已離開時由選單進入 |
| 斷線 | `run-disconnected`；重新連線並重新讀取。斷線時不能確定停止是否送達，因此停用停止按鈕 |
| 整輪中止 | `run-failed`：顯示 `run.error` 對應文案 |
| 工具曾關閉 | `run-interrupted`：進行中的項目為「中斷」 |

操作文案：點擊、輸入文字、按鍵、捲動、停留、選擇、返回或重新整理、回應對話框。沒有可見文字的目標寫「沒有文字的位置」。敏感輸入只寫「已填入測試帳號資料」。

## 8. 測試報告

`report-full`、`report-analyzing`、`report-analysis-failed`、`report-noissue`、`report-partial`、`report-partial-confirm`、`report-partial-analyzed`、`report-settings`、`report-retest`

| 設計圖「網頁排版」報告 | 處理 |
|---|---|
| 人設篩選、瀏覽器畫面、縮圖切換、編號問題清單 | 保留 |
| 信心高／低 | 改為阻斷、重大阻礙、輕微困擾；推測另列「待驗證觀察」 |
| 「6/6 人設」 | 改為「3 位人設：名稱」，不換算比例 |
| 測試計畫「改」 | 改為唯讀的「測試設定」 |
| 在新分頁打開、看那次決策、轉成觀察表、給真人測 | 移除 |
| 路徑重播時間軸 | 改為逐步查看，不暗示真人耗時 |
| 洞察、逐字稿、旅程分頁 | 移除 |

資料全部來自 `getReport`（`run-export`）：

| 區塊 | 資料 |
|---|---|
| 模擬聲明 | `disclaimer`，原文顯示 |
| 完整／部分 | `completeness` |
| 結果表 | `attempts[]` 的 `outcome`、`scheduleStatus` |
| 需人工複核 | `attempts[].reviewReasons[]`；結果旁加標籤，另列一張卡寫原因 |
| 測試對象 | `run.snapshot.target`；測修改版時標題旁顯示「修改版第 N 版」 |
| 問題清單 | `analysis.issues[]`；人設與任務由 `affectedAttemptIds` 推導 |
| 待驗證觀察 | `analysis.observations[]`，要顯示 `whyUnverified` |
| 沒有有效結果 | 條件不足、執行錯誤、中斷、未執行，附原因 |
| 測試設定 | `run.snapshot` |
| 條件不同提示 | `run.comparison.changedSettings` 非空時顯示 |

| 分析狀態 | 畫面 |
|---|---|
| 進行中 | `report-analyzing`；其他內容仍可看 |
| 完成 | `report-full`、`report-partial-analyzed` |
| 完成但沒有問題 | `report-noissue`；停用修改介面 |
| 失敗 | `report-analysis-failed`；可重新分析 |
| 停止後未開始 | `report-partial`；「開始分析」先開 `report-partial-confirm`，再呼叫 `analyzeRun` |

整輪中止或工具曾關閉時沿用 `report-partial`，標題改為「這一輪中途中止」與實際原因，不寫成使用者停止。沒有任何有結果的項目時，停用「開始分析」並說明沒有可分析的紀錄。

排序：阻斷、重大阻礙、輕微困擾，同級依契約順序；編號在圖表與清單一致。

### 點擊圖與 Agent 點擊密度

`report-clicks`、`report-clicks-filter`、`report-clicks-partial`、`report-heat`、`report-zero`、`report-nofilter`

- 資料：`chart.groups[]`、`totals`；底圖為 `representativeEvidenceId`。篩選後統計依[唯一規則](../architecture/evidence-and-charts.md#圖表統計的唯一規則)。
- 人設與任務都可複選，預設全選；任一組全部取消就是 `report-nofilter`。
- 每張圖固定顯示點擊次數、參與人設數、任務範圍。零次點擊顯示 `report-zero`，不畫熱度。
- 不同畫面群組分開，縮圖列切換。名稱用 `screenGroupLabel`：分頁標題 `pageTitle`（沒有就用路徑），加上捲動位置與開啟的彈窗；仍相同時加序號。線框的「首頁」「活動頁」就是分頁標題的示例。
- 問題編號位置取屬於該問題的操作（`relatedActionIds`）中第一個有點擊座標的；沒有才取重現步驟中的，都沒有座標時只列在清單。重現步驟的開頭常是正常的前置操作，直接採用會標錯位置。
- 圖片載入失敗時顯示「畫面證據無法讀取」，不畫任何標記。

### 問題與操作證據

`issue-detail`、`attempt-detail`

- 問題：`title`、`severity`、`description`、`impact`、`reproductionSteps[]`、`evidenceIds[]`、`possibleCause`、`recommendation`。「可能的原因」固定標「推測」，沒有內容就不顯示。
- 每個步驟連到 `actionId` 的操作前、後畫面。沒有操作後畫面時寫「沒有操作後畫面」。
- 單一任務：結果、原因、`actionCount`、`preparationActionCount`、`startConditionCheck`、`judgment.criteria[]`、`reviewReasons[]`、`previewLimits[]`。準備動作另外列出。
- 判定顯示「達成」「沒有達成」「無法確認」。人設自稱完成只在與結果不同時附註，不當成證據。

## 9. 匯出（新畫面）

`export`、`export-working`、`export-failed`、`export-partial`

| 按鈕 | 行為 |
|---|---|
| 下載 ZIP | `exportRunZip`；內含 report.html、run.json、畫面證據 |
| 下載 JSON | `exportRunJson`；明說不含圖片 |

沿用設計圖「改版完成」的檔案列；移除複製連結。一定要顯示「先解壓縮再開啟」。部分報告與未分析報告都可匯出。測試未結束時沒有匯出按鈕。

## 10. 修改計畫（確認點三）

`source-form`、`source-entry`、`source-unsupported`、`plan-loading`、`plan-draft`、`plan-none`、`plan-stale`、`revise-again`、`plan-again`

設計圖「設計方案比較」保留卡片與右側確認方式；A／B 二選一改為一份計畫、可勾選多項；移除難度與步數。

| 欄位 | 資料 |
|---|---|
| 位置 | `registerSourceRequest.path` |
| 入口頁面 | `entryHtml`；只有收到 `entry_html_required` 時出現，選項為 `entryCandidates[]` |
| 同一版、不同版、不確定；說明 | `correspondence.relation`、`note`（說明必填） |
| 修改項目 | `items[].included`、`purpose`、`issueIds`、`files`、`expectedEffect`、`tradeoffs` |

| 按鈕 | 行為 |
|---|---|
| 產生修改計畫 | `registerSource`；支援才呼叫 `createPlan` |
| 確認並修改副本 | 勾選有變時先 `savePlan`，再 `confirmPlan`，成功後 `createRevision` |
| 先不要 | 離開，草稿保留 |

不同版或不確定時，計畫頁加黃色提醒「原始碼可能與測試時不同，請逐項核對」。失效的計畫唯讀。計畫產生失敗沿用 `persona-error` 樣式並可重試。

### 再次修改

1. 對照頁按「再次修改」到 `revise-again`：選基礎版本（預設為正在看的修改版，也可從原始檔重新開始）、寫想調整什麼。
2. 按「產生修改計畫」才呼叫 `createPlan`，帶 `base` 與 `adjustment`。沒有新報告時 `adjustment` 必填，空白時停用按鈕。改選「從原始檔重新開始」時說明變成選填，留空送 null。
3. `plan-again` 顯示基礎版本、使用者的說明、勾選項目與「這次沒有納入」（`notPlanned[]`）。確認後才建立新的副本，編號加一。

不支援原因文案：需要轉換的框架檔案、只有打包後的檔案、找不到入口頁、檔案太多或太大、有連到資料夾外的捷徑、檔案無法讀取。

## 11. 修改結果

`revision-working`、`revision-ready`、`revision-nocapture`、`revision-diff`、`revision-done`、`revision-failed`

| 設計圖「AI 修改介面中」「改版完成」 | 處理 |
|---|---|
| 進行中卡、完成檔案列、修改清單、「還沒驗證」黃卡 | 保留 |
| 手機畫面、步數與字級比較 | 移除；改為桌面視窗的前後截圖 |
| 逐項進度、剩餘時間、停止修改 | 移除；改顯示三個步驟，第一版不能中途停止 |
| 交給真人測試 | 改為手動重新測試 |

| 資訊 | 資料 |
|---|---|
| 狀態 | `revision.status`；`applying`、`checking`、`capturing` 對應三個步驟 |
| 第幾版 | `revision.revisionNumber` |
| 前後截圖 | `pageComparisons[]`；圖片用 `getRevisionCapture` |
| 沒有拍的頁面 | `omittedPages[]`，列出頁名 |
| 檔案差異 | `files[].unifiedDiff`，以「刪除／新增」文字加底色顯示，純文字呈現 |
| 對應項目 | `files[].planItemIds` |
| 五項檢查 | `checks[]` |

| `visualChange` | 顯示 |
|---|---|
| `changed` | 並排兩張截圖，標「畫面有改變」，並提醒網頁自己會變動的內容（時鐘、輪播）也會算進去 |
| `same` | 並排兩張截圖，標「截圖看起來相同」，說明可能要操作後才看得到 |
| `not_comparable` | 沒拍到的一邊寫原因，不放替代圖（`revision-nocapture`） |

沒拍到的原因：`load_failed` 頁面打不開、`capture_timeout` 等太久、`left_preview` 頁面自動離開預覽、`browser_error` 測試瀏覽器發生錯誤。

「開啟修改前」「開啟修改後」呼叫 `openPreview`，在新分頁開啟 `beforeUrl`、`afterUrl` 同一來源下的該頁路徑。`beforeUrl` 為 null 時停用「開啟修改前」，寫明「原本的檔案已經改變，無法開啟當時的版本」。「下載修改檔」呼叫 `exportRevisionZip`。失敗的修改不顯示預覽與下載。

**修改完成後停在這一頁，沒有自動動作。** 使用者可選：

| 選擇 | 位置 | 接著 |
|---|---|---|
| 到此結束 | 「等你決定」卡的主要按鈕 | `revision-done`：下載、匯出、目前狀態。不呼叫後端，之後可從總覽再打開 |
| 用修改版重新測試 | 下方「也可以（選用）」 | `retest-revision` 確認頁 |
| 再次修改 | 下方「也可以（選用）」 | `revise-again` 確認頁 |

## 12. 手動重測（新畫面）

`retest`、`retest-newurl`、`retest-revision`、`retest-revision-blocked`、`report-retest`、`report-revision`

- 先選要測什麼：某個修改版、網址不變、改用其他網址。沒有就緒的修改版時不顯示第一項；有多版時預設最新一版，每版一個選項。
- 「開始測試」呼叫 `createRun` 並帶 `target` 與 `baseRunId`。只有使用者按下才會執行。
- 改用其他網址時不直接開始，回到網址與兩個確認點。
- 選修改版時先呼叫 `checkRevisionTest`，逐一列出任務的起始頁與限制；`canStart` 為 false 時顯示 `retest-revision-blocked`，沒有「開始測試」。畫面不提供輸入預覽位址的欄位。
- 測修改版沿用產生該版那一輪的人設、任務與成功條件，不用重新確認，即使專案後來改過也一樣；畫面寫明沿用哪一輪。
- 測修改版的報告 `report-revision` 固定標示「修改版第 N 版」與「本機預覽，不是正式網址」。`test_target` 不算「條件不同、不適合比較」的警告，改用這段說明。
- 測修改版的報告有問題時，可從報告「再次修改」，基礎版本固定是這輪測的修改版；沒有問題就不提供。
- 報告只說明條件是否不同與上一輪連結，不做兩輪成績對照。

## 原因文案

畫面顯示下表文字，不顯示代碼。文字的唯一來源是 [reason-codes.v1.json](../../contracts/catalog/reason-codes.v1.json) 的 `label`，`npm run check:docs` 會核對兩邊相同。有 `outcomeMessage` 時放在第二行。

| 代碼 | 畫面文字 |
|---|---|
| `success_criteria_met` | 所有成功條件都有畫面證據 |
| `action_limit_reached` | 已達操作上限 |
| `no_progress_limit_reached` | 同一動作連續沒有進展，已停止 |
| `model_turn_limit_reached` | AI 判斷次數已達上限 |
| `persona_gave_up` | 人設依耐心設定放棄 |
| `stop_boundary_reached` | 到達停止邊界，但還沒達成條件 |
| `success_not_met` | 人設認為完成，但畫面顯示沒有達成 |
| `success_unverified` | 無法確認是否達成，先列為未完成 |
| `blocked_claim_unverified` | 人設回報缺少條件，但畫面看不出來 |
| `login_required` | 需要登入，但沒有可用帳號 |
| `credentials_rejected` | 測試帳號無法登入 |
| `test_data_missing` | 缺少任務所需資料 |
| `access_denied` | 網站拒絕存取 |
| `human_verification_required` | 網站要求真人驗證 |
| `prerequisite_task_not_completed` | 前面的必要任務沒有完成 |
| `start_state_not_reached` | 無法準備好起始條件 |
| `site_unreachable` | 網站無法連線 |
| `browser_crashed` | 測試瀏覽器意外關閉 |
| `browser_tool_failed` | 測試瀏覽器操作失敗 |
| `unsupported_interaction` | 需要工具不支援的操作，例如上傳檔案 |
| `attempt_timeout` | 這個任務執行太久，已停止 |
| `model_unavailable` | 重試後仍連不上 Claude |
| `model_timeout` | Claude 太久沒有回覆 |
| `model_auth_failed` | Claude 金鑰無效 |
| `model_quota_exceeded` | Claude 額度不足 |
| `model_refused` | Claude 拒絕執行這項操作 |
| `model_output_invalid` | Claude 的回覆連續無法使用 |
| `model_context_exceeded` | 這個任務的內容太長，Claude 無法繼續 |
| `idle_turn_limit_reached` | AI 連續只看不操作，已停止 |
| `storage_failed` | 無法保存畫面或紀錄 |
| `user_stopped` | 你停止了測試 |
| `run_failed` | 整輪測試中止 |
| `app_interrupted` | 本工具在測試途中關閉 |

需人工複核的原因：

| 代碼 | 畫面文字 |
|---|---|
| `criterion_uncertain` | 有成功條件從畫面看不出來是否達成 |
| `citation_check_failed` | 判斷所引用的畫面或文字核對不符 |
| `early_give_up` | 人設放棄得比設定的耐心早 |
| `model_turn_limit` | 因 AI 判斷次數用完而停止，不一定是介面問題 |
| `blocked_claim_unverified` | 人設回報缺少條件，但畫面看不出來 |
| `preview_limited` | 修改版的預覽環境缺少正式網站的功能，不一定是介面問題 |

修改版預覽的限制：

| 代碼 | 畫面文字 |
|---|---|
| `start_page_missing` | 修改版裡找不到這個任務的起始頁 |
| `login_unavailable` | 預覽不能登入，這個任務會列為條件不足 |
| `test_data_unavailable` | 需要網站裡已有的資料，預覽可能沒有 |
| `external_request` | 頁面會連到外部服務，在預覽中可能失敗 |
| `local_request_missing` | 頁面要讀取的內容不在你提供的檔案裡 |
| `site_link` | 頁面有寫死的正式網址；為了不測到舊版，會擋下這些連結 |
