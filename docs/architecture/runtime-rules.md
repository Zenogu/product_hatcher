# 執行規則

欄位定義以 [`contracts/schemas/`](../../contracts/schemas/) 為準；此處說明行為。標示「★」者需 AI 科學家確認，見 [待確認清單](open-questions-for-ai.md)。

## 版本與確認

```text
Project v1 → PersonaSet v1（草稿 → 確認）→ TaskSpecification v1（草稿 → 確認）→ Run 快照
```

- 固定六位 Persona、三至五個任務；所有 Persona 做相同任務。
- 編輯草稿：同版覆寫。編輯已確認內容：建立下一版草稿，舊版改為 `superseded`。
- 確認時前端送回版本與 `contentSha256`，與後端目前內容相同才成立，避免確認到沒看過的內容。
- 生成任務前，PersonaSet 必須是 `confirmed`。

| 改了什麼 | 立即結果 |
|---|---|
| Project 網址、簡介或存取條件 | Project 版本加一；建立內容相同的下一版 PersonaSet 草稿待確認；TaskSpecification → `needs_review` |
| Persona | PersonaSet 新草稿；TaskSpecification → `needs_review` |
| 任務 | TaskSpecification 新草稿 |

`needs_review` 的任務不能執行。使用者可在 Persona 重新確認後，直接儲存（沿用原任務、改綁新版 Persona）或重新生成，兩者都會產生新草稿並需要再次確認。

建立 Run 時把 Project、PersonaSet、TaskSpecification、限制、瀏覽器、模型與提示版本完整複製到 `snapshot`，存下雜湊，之後永不修改。重測時建立新 Run，用 `comparison` 記錄上一輪 ID 與不同的設定；上一輪的結果與修改內容不得進入測試模型。

## 執行順序

Persona 1 的全部任務 → Persona 2 …，任何時候最多一個任務在執行。每個 Persona 有獨立的瀏覽器工作階段；每個任務都用全新的模型上下文 ★。`startConditions.session` 決定同一 Persona 是否沿用前一任務的登入與頁面狀態。

每個任務：

1. 前置任務未完成 → `blocked_precondition`／`prerequisite_task_not_completed`。
2. 建立工作階段並開啟起始頁。
3. 需要登入時執行準備動作（`phase: "preparation"`），另計次數，不計入任務上限，也不進圖表，但報告要能看到。
4. 檢查起始條件並留截圖。做不到就回報條件不足，不假設已重置。
5. 觀察 → 模型決定 → 執行 → 再觀察，直到結束。
6. 判定結果。

## 計數與限制

**一筆通過格式檢查、交到執行器的操作工具呼叫，就是一筆 ActionEvent、計一次**，不論成功、失敗或被攔下。輸入整段文字算一次；連點兩下算一次。`wait_and_observe`、`finish_task`、截圖不計次。模型輸出格式錯誤不算操作，另有上限。

執行器**不自動重試操作**；要再試由模型重新決定，並再計一次。只有 Claude 連線的 429、5xx、連線中斷會自動重試，次數記在 `modelRetryCount`，且重試不另計模型回合。

| 限制 | 預設 | 達到後 |
|---|---|---|
| 每任務操作數（可逐項調整） | 30 | `action_limit_reached` |
| 同一動作連續無進展（可逐項調整） | 3 | `no_progress_limit_reached` |
| 每任務模型回合 | 60 | `model_turn_limit_reached` |
| 連續未操作的回合 | 5 | `idle_turn_limit_reached` |
| 連續格式錯誤的模型輸出 | 3 | `model_output_invalid` |
| 準備動作 | 15 | `start_state_not_reached` |
| Claude 單次請求／重試 | 120 秒／2 次 | `model_timeout`／`model_unavailable` |
| 單一操作 | 10 秒 | 該操作失敗，任務繼續 |
| 換頁／起始頁載入 | 30 秒 | 操作失敗／`site_unreachable` |
| 操作後等待畫面穩定 | 5 秒 | 直接截圖繼續 |
| 單一任務總時間 | 20 分鐘 | `attempt_timeout` |
| 連續執行錯誤的任務 | 3 個 | 整輪 `failed` |

模型回合上限不得低於任一任務的操作上限。這些預設是為了防止失控，T07、T12 實測後可調整。

### 同一動作與無進展

- **同一動作**：種類、頁面、目標（角色、可見文字、在頁面上的位置）與參數都相同。以座標點擊時，落在同一個 16×16 px 格子視為相同。算法是 `derive.mjs` 的 `sameActionKey`。
- **沒有進展**：操作前後的 `progressSha256` 相同。它涵蓋網址、捲動位置、開啟的彈窗、可見文字、可見元素的位置與狀態、欄位值（先雜湊）、對話框與分頁數。
- 操作前先隔 500 毫秒觀察兩次，自行變動的元素（輪播、時鐘）不納入比較 ★。
- 動作不同、或有任何進展，就重新計算。第一次無進展算 1，達到上限立即停止。

例：畫面 A → 按「預約」三次都沒變 → 次數 1、2、3 → 停止。中間改按別的按鈕且無反應，次數回到 1。

這是程式規則，模型不能自行宣告卡住，也不能要求延長。限制：無關的畫面改變會被視為有進展，此時由操作上限兜底。

## 模型工具

名稱與欄位見 [tools.v1.json](../../contracts/model-tools/tools.v1.json)；說明文字與提示由 AI 科學家撰寫。

- 使用自訂工具並設 `strict: true`，一次只允許一個工具呼叫（`disable_parallel_tool_use`）。
- 每次操作後回傳 `ToolResult` 與新截圖。
- `navigate` 只能返回、重新整理、回起始頁、回上一個分頁；不能輸入任意網址，避免猜路徑。
- 新分頁自動成為目前分頁；瀏覽器對話框由 `respond_dialog` 處理。
- 官方結構化輸出不支援數值範圍與大於 1 的 `minItems`，所以後端收到後必須再用實體 schema 驗證一次。
- 模型回覆 `refusal` → `model_refused`；被 token 上限截斷 → 視為格式錯誤。

**型號（候選，未經 T07 實測）**：先測 `claude-opus-5-6`（[官方建議](https://platform.claude.com/docs/en/models/overview)的一般起點），以 `claude-sonnet-5-6` 作較低成本對照。通過前 `verification` 一律為 `candidate`。

## 停止邊界與停止檢查點

**停止邊界**（例如付款送出前）：使用者確認的 `stopBoundaries`。目標的可見文字去除前後空白、忽略大小寫後等於 `blockedLabels` 任一項，就不送出。按 Enter 或空白鍵時，檢查目前焦點元素及所屬表單的送出按鈕。被攔下的動作仍計次，任務隨即結束並進入判定，所以「走到確認頁」仍可能是完成。限制：只比對可見文字，純圖示按鈕攔不到，介面需提示使用者。

**人工停止檢查點**：派發任務前、送出模型請求前、收到模型回覆後、送出操作前。按下停止後：

1. Run → `stopping`，記錄 `stopRequestedAt`，取消等待中的模型請求。
2. 已送出的操作最多等到它自己的逾時，保存成功、失敗或 `unknown`。
3. 執行中的任務 → `interrupted`，其餘 → `not_run`，原因都是 `user_stopped`；不判定、不推測結果。
4. Run → `stopped`。已有證據全部保留，可看部分報告與匯出。

停止後**不自動**呼叫模型分析，避免使用者喊停後仍產生費用；可在報告頁手動執行。

## 任務結果

排程狀態與任務結果是兩個欄位：

| `scheduleStatus` | `outcome` | 意義 |
|---|---|---|
| `pending`、`running` | null | 等待中、執行中 |
| `finished` | 四類之一 | 已得出結果 |
| `interrupted` | null | 做到一半被停止，不評價成敗 |
| `not_run` | null | 從未開始 |

全部原因碼與中文說明見 [reason-codes](../../contracts/catalog/reason-codes.v1.json)。

任務迴圈結束時（執行錯誤除外）**一律判定一次**：`visible_text`、`url_contains` 由執行器用最後畫面檢查；`semantic` 由獨立的模型請求檢查，不提供 Persona 的自述內容 ★。依序決定：

1. 發生執行錯誤 → `execution_error`。
2. 所有條件都是 `met`，且各有屬於本任務的證據 → `completed`，即使同時碰到上限。
3. 判定有畫面證據顯示缺少前置條件 → `blocked_precondition`。
4. 其餘 → `not_completed`。原因取結束的原因；Persona 自稱完成時，有 `not_met` 為 `success_not_met`，只剩 `uncertain` 為 `success_unverified`。

判定請求本身失敗 → `execution_error`，操作證據照樣保留。Persona 自稱完成**不能**決定結果，也不會因判定不符而繼續，以免洩漏答案。

執行中模型不會因為條件已達成而被通知；它必須自行發現並結束。

## 整輪狀態

`pending → running → completed`；`running → stopping → stopped`；任何未結束狀態都可能 → `failed`；`pending → stopped`。

- `completed` 只代表排程跑完。
- 單一任務執行錯誤不影響下一個任務；瀏覽器當掉就重開。原因碼標示 `endsRun` 者（金鑰、額度、磁碟）或連續三個執行錯誤，整輪 → `failed`，其餘任務 `not_run`／`run_failed`。
- 正常跑完後自動分析一次，狀態獨立記在 `analysisStatus`。分析失敗不影響基本報告，可重試。
- 第一版同時只允許一輪執行，不續跑中斷的 Run。
