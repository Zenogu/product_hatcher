# AI 需求在契約中的位置

原本的需求清單已於 G0 收斂。本頁記錄每項的去向；正式定義以 [`contracts/`](../../contracts/README.md) 為準，理由見 [決策 0002](../decisions/0002-g0-contract-convergence.md)。

## 1. 各實體

| 實體 | 需求 | 契約位置 |
|---|---|---|
| Persona | 六個策略值 | `strategy`；規則文字在 [persona-strategy](../../contracts/catalog/persona-strategy.v1.json) |
| PersonaSet | 差異檢查結果 | 不另存；由 `diversityProblems` 重算，API 回傳 `diversityCheck`，確認前必須通過（R05） |
| | 生成時的假設 | `assumptions` |
| TaskSpecification | 成功條件獨立 ID | `criterionId`，由後端產生 |
| | 需要登入但還沒有帳號 | `reviewItems` 的 `missing_credential`，由程式產生；可存草稿，不能確認 |
| | 可用資料與登入分開 | `availableData`、`requiredData`、`login`；登入只存 `credentialRef` |
| | 洩露檢查與使用者看過警示、缺少的條件 | `reviewItems`；納入確認雜湊 |
| Run | 提示 ID、版本、雜湊、模型、effort、工具版本 | `snapshot.model`：`steps`、`modelId`、`toolsVersion` |
| TaskAttempt | 排程狀態、結果、停止原因分開 | `scheduleStatus`、`outcome`（與 `outcomeReason`）、`stopReason` |
| | 已判定／尚未判定 | `judgmentStatus` |
| | 需要複查與原因 | `reviewReasons` |
| | 逐條判定與證據 | `judgment.criteria` |
| | Persona 的主張 | `personaReport` |
| | 各種計數 | `actionCount`、`modelTurnCount`、`deadEndCount`；連續無進展在每筆操作的 `noProgressStreak` |
| ActionEvent | 同一動作、執行結果、進展 | `sameActionKey`、`status`、`progressResult`；每筆 ActionEvent 都計數，不另設欄位 |
| | 前後證據與一句理由 | `beforeEvidenceId`、`afterEvidenceId`、`modelReason` |
| | 目標文字、類型、區塊 | `target` 的 `label`、`role`、`region` |
| Evidence | 可見文字、指紋、雜訊區、可否捲動 | `visibleText`、`progressSha256`、`noiseRegionCount`、`canScroll` |
| | 可見元素清單 | 不放進 Evidence；完整觀察存在本機檔案，不匯出（ADR-0003） |
| Issue | 事實、影響、推測、建議分欄 | `observedFact`、`impact`、`possibleCause`、`recommendation` |
| | 歸因的操作與次數 | `relatedActionIds`；次數由程式重算，不另存 |
| Observation | 為何不確定、如何驗證，沒有等級 | `whyUnverified`、`howToVerify` |
| ChangePlan | 問題、檔案、目的、效果、取捨、來源雜湊 | `items`、`notPlanned`、`baseManifestSha256`；再次修改另有 `baseRevisionId`、`adjustment` |

## 2. 停止原因

| 語意 | 代碼 |
|---|---|
| 回報完成／做不到／缺少條件 | `persona_claimed_completed`／`persona_gave_up`／`persona_reported_blocked` |
| 操作上限／重複無進展／模型回合上限 | `action_limit_reached`／`no_progress_limit_reached`／`model_turn_limit_reached` |
| 碰到任務邊界 | `stop_boundary_reached` |
| 格式錯誤／拒答／空轉 | `model_output_invalid`／`model_refused`／`idle_turn_limit_reached` |
| 起始條件不成立 | `start_state_not_reached` 等條件不足原因碼 |
| 工具或連線錯誤 | `browser_crashed`、`site_unreachable` 等執行錯誤原因碼 |
| 使用者停止 | 不是 `stopReason`；用 `scheduleReason` 的 `user_stopped` |

## 3. 工具

以 [tools.v1.json](../../contracts/model-tools/tools.v1.json) 為準。與原需求不同處：

- 「上一頁／重新整理」合併為 `navigate`，另有回起始頁與回上一個分頁；不提供往前一頁。
- 另有 `select_option` 與 `respond_dialog`，因為下拉選單與瀏覽器對話框無法只靠點擊可靠處理。
- 捲動距離由模型提供，但比較同一動作時不看距離。
- 所有操作工具都要填 `reason`；`ToolResult` 不回傳剩餘次數。

## 4. N1～N8

| # | 結論 |
|---|---|
| N1 人工停止 | 需求負責人決定：`interrupted`、`outcome` 為 null，不判成敗 |
| N2 數值 | 16 px、500 ms、5 秒先作預設；像素差異比例不採用，T11 校準後再決定 |
| N3 視窗 | 1280×800、比例 1，定案 |
| N4 工具 | 自訂工具，定案；T07 驗證 API 接受度 |
| N5 回合與重試 | 操作上限 × 2 ＋ 10；空轉第 3 次提醒、第 5 次停止；格式錯誤 3；重試 2。T07 實測 |
| N6 任務間瀏覽器狀態 | 依 `startConditions.session` |
| N7 起始條件檢查 | 程式先檢查；其餘列入 `unverified`，由判定步驟看畫面 |
| N8 提前停止範圍 | 維持最小 2：設 1 會讓任何一次失誤就停止。低於或等於 `switchAfter` 時以 `strategy_limit_conflict` 提醒 |
