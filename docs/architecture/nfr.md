# 非功能需求的實作位置與檢查

對應 PRD 第 7 節的 NFR-01～NFR-08。

第一版的檢查結果見[驗收紀錄](../acceptance.md)，自動測試則在每次 `npm run check` 執行。驗收紀錄依 AC 編號整理，**沒有逐條對應下表**；NFR-01 還缺在沒裝 Orca 的電腦上實測，和真實 Claude 有關的部分都還沒驗證。

| ID | 實作位置 | 檢查方法 |
|---|---|---|
| NFR-01 獨立啟動 | `server/main.ts`、根目錄指令 | 關閉 Orca，在全新複製的資料夾依說明啟動並走完流程；搜尋 `src/` 與相依清單，不得出現 `orca` |
| NFR-02 金鑰只在後端 | `server/secrets`、`server/model` | 用測試金鑰跑整合測試，搜尋前端建置檔、API 回應、送往模型的內容、`data/`、日誌與匯出 ZIP，都不得出現 |
| NFR-03 說明送出的資料 | `src/web` 金鑰設定頁與開始測試頁 | UI 檢查：開始前可看到「簡介、任務、畫面截圖會送至 Claude API，費用由你的帳號支付」 |
| NFR-04 可追溯 | `runner` 建立快照；`storage` | 規則 R02、R03；報告顯示模型、提示、瀏覽器版本；介面不宣稱每次路徑相同 |
| NFR-05 可檢查的限制 | `runner/limits`、`model` 重試 | 以假模型分別觸發每一種上限、逾時與重試，核對原因碼與次數；規則 R07、R10 |
| NFR-06 失敗仍保留證據 | `storage` 只附加檔與啟動復原；`analysis` 獨立狀態 | 執行中強制結束程序後重啟；讓分析失敗；確認操作、截圖與基本報告仍可讀 |
| NFR-07 不捏造 | `analysis` 證據檢查、`shared/chart-data.ts`、`export` | 規則 R08～R15；讓假模型回傳不存在的 ID，確認被移除或降級 |
| NFR-08 修改範圍與匯出安全 | `server/revision`、`export`、`src/report` CSP | 修改前後比對原始資料夾雜湊；測試 `..`、junction；以含 `<script>` 的頁面文字匯出，確認不執行 |
