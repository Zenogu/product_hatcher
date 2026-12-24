# 契約

前後端、模型策略、圖表與匯出共用的唯一格式。說明與對照表見 [架構總覽](../docs/architecture/README.md)。

| 位置 | 內容 |
|---|---|
| `schemas/` | JSON Schema（draft 2020-12）。欄位、狀態、原因碼只在這裡定義 |
| `api/endpoints.v1.json` | 每個端點的方法、路徑、請求、回應與錯誤碼 |
| `catalog/` | 錯誤碼、結果原因碼與中文說明 |
| `model-tools/tools.v1.json` | Claude 自訂工具的名稱與輸入欄位 |
| `model-tools/model-steps.v1.json` | 七個提示的正式名稱、可用輸入、輸出格式與候選設定 |
| `catalog/persona-strategy.v1.json` | 六個策略值與固定規則文字 |
| `scripts/derive.mjs` | 雜湊、畫面分組、同一動作、進展、任務結果、問題等級、座標、圖表統計、測試清單、修改版網址對應的參考演算法 |
| `scripts/names.mjs` | 名稱檢查；文件、提示與評估只能用契約已有的名稱 |
| `scripts/rules.mjs` | JSON Schema 查不到的跨欄位、跨檔規則 R01～R25 |
| `examples/valid/` | 正確範例，可當開發 fixture；**全部是虛構資料** |
| `examples/invalid/cases.json` | 錯誤範例：正確範例加一個改動，並寫明必須因什麼原因被擋 |

## 驗證

需要 Node 26。在 `contracts/` 內執行：

```powershell
npm ci
npm run validate        # schema、範例、跨檔規則、錯誤碼、端點、模型工具
npm run check:docs      # 文件連結、名稱、C01～C09 與 PRD 第 6 節對照
npm run examples:build  # 重新產生 examples/valid；產出固定，git diff 應為空
```

錯誤範例的 `expect` 有兩種：`keyword`＋`path` 表示必須由 schema 在該位置擋下；`rules` 表示必須通過 schema，且**恰好**觸發列出的規則。`rehash` 是改動後重算雜湊，讓範例只錯在要測的地方。

`docs/ai/`、`prompts/` 與 `evals/` 由專案根目錄的 `node evals/check-cases.mjs` 對照本資料夾檢查；改了契約兩邊都要跑。

## 目前版本

**1.2.0**（2026-12-24，G0b 補齊畫面所需欄位）。相對 1.1.0 有新增必填欄位與改名，屬不相容；因第一版尚未上線、沒有任何保存的資料，依下方規則不升主版號。工具版本維持 1.1.0。變更清單見 [決策 0003](../docs/decisions/0003-ux-contract-gaps.md)，前一版見 [決策 0002](../docs/decisions/0002-g0-contract-convergence.md)。

2026-12-24 補上 `static-change-edits` 的名稱與輸入，並允許 `fileEdits` 為空清單。這些只用於模型請求，不改變任何保存的資料，所以版本維持 1.2.0；見 [決策 0004](../docs/decisions/0004-file-edits-prompt.md)。

同日把 `noProgressLimit` 的預設值由 3 改為 4，允許範圍不變，既有內容仍有效；範例中的 3 是使用者自訂值。見 [決策 0005](../docs/decisions/0005-no-progress-default.md)。

## 改版規則

- 欄位、列舉、工具名稱的任何改動都由架構師修改，並同步更新範例。
- 相容的新增升次版號；移除、改名或改變意義升主版號，`$id` 路徑改為 `/v2/`。第一版上線前，不相容的改動只升次版號，但要在交接中說明。
- 讀取端遇到不認得的 `schemaVersion` 必須拒絕，不可猜測。
