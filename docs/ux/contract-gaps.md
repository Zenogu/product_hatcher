# 契約缺口與處理結果

G1～G14 原本以契約 1.0.0 檢查，已在契約 1.2.0 全部有結論。理由與取捨見[決策 0003](../decisions/0003-ux-contract-gaps.md)，技術做法見[靜態修改](../architecture/static-change.md)。

| # | 原本的缺口 | 結果 | 做法 | 畫面 |
|---|---|---|---|---|
| G1 | 修改版無法順利重測 | 已補 | `createRun` 的 `target` 可直接指定修改版；位址由後端固定提供。`checkRevisionTest` 事先列出限制 | `retest-revision`、`retest-revision-blocked`、`report-revision` |
| G2 | 缺帳號時任務草稿無法儲存 | 已補 | 草稿可儲存，`missing_credential` 提醒會擋下確認 | `task-nocred` |
| G3 | 無法從一輪測試找回計畫與副本 | 已補 | `listChanges`（可用 `runId` 篩選）、`getSource` | `overview` |
| G4 | 沒有讀取網址檢查截圖的端點 | 已補 | `getAccessScreenshot` | `access-ok`（畫面不變） |
| G5 | 缺少資料沒說影響哪些任務 | 已補 | 用 `reviewItems[].taskId`；前端不再自行比對 | `task-draft` |
| G6 | 歷次測試清單資訊不足 | 已補 | `runList` 加上各種結果數量、完整／部分、測試對象、重測來源 | `overview` |
| G7 | 入口頁候選沒有約定欄位 | 已補 | 錯誤碼 `entry_html_required` 與 `entryCandidates[]` | `source-entry`（畫面不變） |
| G8 | 專案沒有名稱 | 已補 | `project.name` 選填；`renameProject` 不影響確認狀態 | `project-new*`、`projects`、`project-rename` |
| G9 | 畫面群組沒有易懂的名稱 | 已補 | Evidence 與圖表群組保存 `pageTitle`；名稱算法 `screenGroupLabel` | `report-clicks*`、`report-heat`（畫面不變） |
| G10 | 修改進度沒有逐項狀態、不能停止 | 部分採用 | 增加 `capturing`，共三個步驟；**第一版不做**逐項進度與中途停止 | `revision-working` |
| G11 | 沒有修改前後的畫面 | 已補 | `pageComparisons[]` 保存同條件的真實截圖；拍不到就寫原因 | `revision-ready`、`revision-nocapture` |
| G12 | 沒有刪除功能 | **第一版不做** | PRD 沒有要求；不顯示刪除按鈕 | 無 |
| G13 | 重新產生會不會覆寫沒寫 | 已補 | 建立新版草稿並取代目前版本；要帶 `baseVersion`，畫面先提醒，失敗時保留原版 | `persona-regenerate`、`task-regenerate` |
| G14 | 訊息含內部用詞 | 已補 | 錯誤與原因文案改用「人設」等白話，兩份檢查指令會擋下不一致 | 所有錯誤畫面 |

## G0 新增、線框原本沒有顯示的欄位

| 欄位 | 畫面 |
|---|---|
| 人設差異檢查 `diversity` | `persona-draft`（通過）、`persona-similar`（不通過） |
| 任務洩題提醒 `leak_risk` | `task-draft` |
| 需人工複核 `reviewReasons` | `report-full`、`report-revision`、`attempt-detail` |
| 問題的可能原因 `possibleCause` | `issue-detail`，標示「推測」 |
| 六個策略欄位 `strategy` | `persona-edit` |
| 給 AI 用的資料 `availableData` | 任務卡片與 `task-edit` |

## 設計圖有、契約沒有，因此移除

- 放聲思考：沒有保存模型說法，改為列出實際操作與畫面是否改變。
- 大約還要幾分鐘：沒有估算來源，改為已結束項目數與已經過時間。
- 信心高低、人設年齡、性別、照片、生活情境：不在 PRD 與契約內。
