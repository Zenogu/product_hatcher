# 第一版畫面規格（T03）

外觀沿用[設計圖](../../design/screens/)，功能以 [PRD](../../PRD.md) 與[決策 0001](../decisions/0001-mvp-scope-and-design.md) 為準。這是規格與線框；實際畫面在 `src/web/`，兩者不同時以[決策紀錄](../decisions/)與程式為準。

| 文件 | 內容 |
|---|---|
| [線框索引](wireframes/index.html) | 91 張靜態畫面，用瀏覽器直接開啟 |
| [flow.md](flow.md) | 流程、左側選單、步驟列、確認點與停止 |
| [visual-spec.md](visual-spec.md) | 顏色、字級、間距、元件、可及性調整 |
| [screens.md](screens.md) | 每個畫面的欄位、按鈕、文案、資料來源與狀態 |
| [contract-gaps.md](contract-gaps.md) | 契約缺口 G1～G14 的處理結果 |
| [checks.md](checks.md) | 線框檢查方法與結果 |

契約依據：`contracts/` 1.2.0。補齊契約的理由見[決策 0003](../decisions/0003-ux-contract-gaps.md)。

## 需求與畫面對照

| PRD | 畫面（`wireframes/` 內檔名） |
|---|---|
| FR-01 專案與存取檢查 | `project-new*`、`project-rename`、`access-*`、`overview` |
| FR-02 人設 | `persona-*` |
| FR-03 任務說明書 | `task-*` |
| FR-04 真實瀏覽器執行 | `task-confirmed`（固定視窗、順序）、`run-running`、`attempt-detail`；資訊隔離由後端負責，畫面只說明 |
| FR-05 上限與結果分類 | `task-edit`、`report-full`、`report-partial`、`attempt-detail` |
| FR-06 進度與停止 | `run-running`、`run-stop`、`run-stopping`、`run-stopped`、`report-partial` |
| FR-07 操作證據 | `issue-detail`、`attempt-detail` |
| FR-08 問題報告 | `report-full`、`report-settings`、`issue-detail`、`report-noissue`、`report-analysis-failed` |
| FR-09 點擊圖與熱力圖 | `report-clicks*`、`report-heat`、`report-zero`、`report-nofilter` |
| FR-10 保存與匯出 | `overview`、`export*` |
| FR-11 修改計畫 | `source-*`、`plan-*` |
| FR-12 副本、預覽、差異、重測 | `revision-*`、`revise-again`、`plan-again`、`retest*`、`report-retest`、`report-revision` |
| 首次 Claude 設定（PRD 3、NFR-02、NFR-03） | `key-*` |

| 必要控制點 | 畫面 | 使用者按下 |
|---|---|---|
| 確認一：人設 | `persona-draft` | 確認並產生任務 |
| 確認二：任務說明書 | `task-draft` | 確認說明書（之後另按「開始測試」） |
| 確認三：修改計畫 | `plan-draft`、`plan-again` | 確認並修改副本 |
| 修改完成後 | `revision-ready` | 到此結束；或自選重新測試、再次修改，兩者都另有確認頁 |
| 人工停止 | `run-running` → `run-stop` → `run-stopping` → `run-stopped` | 停止測試 |

## 決策 0001 的六類補齊畫面

| 類別 | 畫面 |
|---|---|
| Claude 金鑰設定 | `key-new`、`key-checking`、`key-rejected`、`key-offline`、`key-saved`、`key-env`、`key-delete` |
| 任務說明書 | `task-*`、`start-busy` |
| 無法存取、需登入、缺資料 | `access-unreachable`、`access-login`、`access-denied`、`access-human`、`access-login-form`、`access-data-form`；缺資料另在 `task-draft` 提醒 |
| 停止、部分報告與各種結果 | `run-stop*`、`run-failed`、`run-interrupted`、`report-partial*` |
| 計畫、對照、差異 | `plan-*`、`revision-*`、`revise-again` |
| 匯出與重測 | `export*`、`retest*`、`report-retest`、`report-revision` |
