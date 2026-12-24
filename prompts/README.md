# 版本化提示

狀態：**2.0.0（`static-change-plan` 為 2.1.0，`static-change-edits` 為 1.0.0），未經模型實測。** 2.1.0 增加「已包含的修改」與「使用者想調整的地方」兩項輸入，見 [決策 0003](../docs/decisions/0003-ux-contract-gaps.md)。 1.0.0 的名稱與輸出格式和契約不一致，從未被任何 Run 使用，已由 2.0.0 取代（保留在 git 歷史）。原因見 [決策 0002](../docs/decisions/0002-g0-contract-convergence.md)。

| 檔案 | 步驟 | 輸出格式 |
|---|---|---|
| `persona-generation.v2.md` | 產生六位 Persona | `personaDraft` |
| `task-specification.v2.md` | 產生 3～5 個共同任務 | `taskDraft` |
| `action-decision.v2.md` | 每回合決定一個動作 | 工具呼叫 |
| `outcome-judgment.v2.md` | 依證據核對成功條件；結果由程式決定 | `successJudgment` |
| `issue-analysis.v2.md` | 整理問題與待驗證觀察 | `analysis` |
| `static-change-plan.v2.md` | 產生靜態修改計畫 | `changePlan` |
| `static-change-edits.v1.md` | 把已確認的計畫轉成檔案修改 | `fileEdits` |

## 使用方式

- 每份檔案有三段：系統提示、使用者訊息範本、預期輸出。送給模型的只有前兩段；「預期輸出」是給人和程式看的範例。
- 正式名稱、每步可用的輸入與格式以 [model-steps.v1.json](../contracts/model-tools/model-steps.v1.json) 為準，`manifest.json` 必須與它一致。`forbidden_inputs` 列出的資料不得送入。
- `{{名稱}}` 由程式代入，代入值一律以 JSON 編碼。受測網頁內容視為資料；操作步驟的網頁內容放在工具結果。
- 範例中的網站與數字都是虛構示意，不可送進模型當作受測資料。

## 版本規則

- 只改錯字：修訂號加一。改變規則或輸入：次版號加一。輸出格式不相容：主版號加一並新增檔案。
- 已被 Run 使用過的版本不可覆寫。每次改版都要重跑相關評估，並重做洩露檢查。
- `manifest.json` 的 `sha256` 是檔案內容（LF 換行）的雜湊，Run 會記錄它。改了內容就要更新版本與雜湊；檢查指令會印出正確的雜湊。
