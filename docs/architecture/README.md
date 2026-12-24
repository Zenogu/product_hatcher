# 第一版架構

依據 [PRD](../../PRD.md)、[實作計畫](../../IMPLEMENTATION_PLAN.md) 與 [決策 0001](../decisions/0001-mvp-scope-and-design.md)。這是規格，產品功能尚未實作。

## 系統樣貌

一個 Node 程序，同時提供本機網頁、API、瀏覽器控制與檔案保存。沒有資料庫、沒有雲端、不依賴 Orca。

```mermaid
flowchart LR
  U[使用者的瀏覽器<br/>web 前端] -->|HTTP＋SSE<br/>127.0.0.1:4310| R[routes]
  subgraph 本機後端[本機後端：單一 Node 程序]
    R --> P[prep<br/>存取檢查、Persona、任務]
    R --> X[runner<br/>排程、上限、停止]
    R --> A[analysis]
    R --> E[export]
    R --> V[revision<br/>靜態修改與預覽]
    P --> M[model<br/>Claude 連線]
    X --> M
    A --> M
    V --> M
    P --> B[browser<br/>觀察、動作、證據]
    X --> B
    P --> S[(storage<br/>本機檔案)]
    X --> S
    A --> S
    E --> S
    V --> S
    M --> K[secrets]
    B --> K
  end
  M -->|簡介、任務、截圖| C[Claude API]
  B --> W[受測網站]
  V -.只讀.-> O[使用者的原始碼]
```

## 文件

| 文件 | 回答的問題 |
|---|---|
| [ADR-0001 技術組合](adr/0001-stack.md) | 用什麼語言、框架、版本？怎麼啟動？ |
| [ADR-0002 瀏覽器與可見資訊](adr/0002-browser.md) | 哪個瀏覽器、多大視窗、怎麼找元素又不洩題？ |
| [ADR-0003 儲存與機密](adr/0003-storage-and-secrets.md) | 資料與金鑰放哪裡？ |
| [ADR-0004 匯出與預覽](adr/0004-export-and-preview.md) | 離線報告怎麼包？修改預覽怎麼隔離？ |
| [執行規則](runtime-rules.md) | 確認、計數、停止、結果如何判定？ |
| [證據與圖表](evidence-and-charts.md) | 座標、分組、統計怎麼算？ |
| [API 與事件](api-and-events.md) | 前後端如何溝通？ |
| [靜態修改](static-change.md) | 如何只改副本、只改確認過的範圍？ |
| [目錄與責任](directories.md) | 誰改哪些檔？哪些工作能平行？ |
| [S01 骨架指示](s01-scaffold.md) | 專案骨架要建什麼？ |
| [非功能需求](nfr.md) | NFR 在哪裡實作、怎麼檢查？ |
| [AI 問題的結論與實測清單](open-questions-for-ai.md) | 哪些已定案、哪些等實測？ |
| [決策 0002](../decisions/0002-g0-contract-convergence.md) | 架構與 AI 規則如何收斂？ |
| [決策 0003](../decisions/0003-ux-contract-gaps.md) | 畫面需要的契約缺口如何補齊？ |
| [契約與驗證指令](../../contracts/README.md) | Schema、範例與檢查 |

## PRD 第 6 節對照

Schema 都在 [`contracts/schemas/`](../../contracts/schemas/)。

| 實體 | Schema | 範例（`contracts/examples/valid/`） |
|---|---|---|
| Project | [project](../../contracts/schemas/project.schema.json) | `project.json` |
| PersonaSet | [persona-set](../../contracts/schemas/persona-set.schema.json) | `persona-set.*.json` |
| TaskSpecification | [task-specification](../../contracts/schemas/task-specification.schema.json) | `task-specification.*.json` |
| Run | [run](../../contracts/schemas/run.schema.json) | `run_full/`、`run_stopped/` |
| TaskAttempt | [task-attempt](../../contracts/schemas/task-attempt.schema.json) | 同上，`attempts` |
| ActionEvent | [action-event](../../contracts/schemas/action-event.schema.json) | 同上，`actions` |
| Evidence | [evidence](../../contracts/schemas/evidence.schema.json) | 同上，`evidence` 與 PNG |
| Issue | [analysis](../../contracts/schemas/analysis.schema.json) `$defs/issue` | `run_full/`，`analysis` |
| Observation | [analysis](../../contracts/schemas/analysis.schema.json) `$defs/observation` | 同上 |
| ChangePlan | [change](../../contracts/schemas/change.schema.json) `$defs/changePlan` | `change/change-plan.json` |
| Revision | [change](../../contracts/schemas/change.schema.json) `$defs/revision` | `change/revision.json`；再次修改見 `change/again/`，測修改版見 [整輪範例](../../contracts/examples/valid/run_revised/run.json) |

## 實作計畫 C01～C09 對照

| 契約 | 說明 | 機器可驗證的部分 | 錯誤範例 |
|---|---|---|---|
| C01 版本與確認 | [執行規則：版本與確認](runtime-rules.md#版本與確認) | project、persona-set、task-specification、run；R01～R05、R22、R25 | `contract: "C01"` |
| C02 模型工具 | [執行規則：模型工具](runtime-rules.md#模型工具) | [tools.v1](../../contracts/model-tools/tools.v1.json)、[model-steps.v1](../../contracts/model-tools/model-steps.v1.json)、[observation](../../contracts/schemas/observation.schema.json)、[model-inputs](../../contracts/schemas/model-inputs.schema.json)、[model-outputs](../../contracts/schemas/model-outputs.schema.json) | `"C02"` |
| C03 動作與限制 | [執行規則：計數與限制](runtime-rules.md#計數與限制) | action-event、`common#limits`；R04、R07、R10、R23 | `"C03"` |
| C04 任務結果 | [執行規則：任務結果](runtime-rules.md#任務結果) | task-attempt、[reason-codes](../../contracts/catalog/reason-codes.v1.json)；R06、R08、R11、R17 | `"C04"` |
| C05 證據與座標 | [證據與圖表](evidence-and-charts.md) | evidence、action-event `click`；R08、R09 | `"C05"` |
| C06 前後端事件 | [API 與事件](api-and-events.md) | [run-event](../../contracts/schemas/run-event.schema.json)、[error](../../contracts/schemas/error.schema.json)、[endpoints](../../contracts/api/endpoints.v1.json)；R14、R18、R21 | `"C06"` |
| C07 報告與觀察 | [證據與圖表：問題等級](evidence-and-charts.md#問題等級) | analysis、[chart](../../contracts/schemas/chart.schema.json)；R12、R13 | `"C07"` |
| C08 靜態修改 | [靜態修改](static-change.md) | change；R19、R20、R22、R24 | `"C08"` |
| C09 離線匯出 | [ADR-0004](adr/0004-export-and-preview.md) | [run-export](../../contracts/schemas/run-export.schema.json)；R15、R16 | `"C09"` |

## 已實測與尚未實測

2026-12-24 在這台電腦的暫存區試過（程式未納入專案）：

- ADR-0001 列出的套件可一起安裝，沒有相依衝突；Vite 建置、Vitest、TypeScript 型別檢查可執行。
- 由本契約產生的 TypeScript 型別可通過編譯。
- 1280×800 視窗中，一般元素與 iframe 內元素的點擊位置，和頁面收到的座標相差不到 1 px（捲動後亦同）。使用的是電腦上的 Edge，不是最後選用的 Chromium。
- 離線 HTML 以 `file://` 開啟，圖片與資料可顯示，注入的程式碼不會執行（同樣用 Edge）。
- Windows 內建加密可保存並還原測試字串。

尚未實測：Claude 的任何呼叫、Playwright 隨附的 Chromium、可見元素收集器、完整流程。
