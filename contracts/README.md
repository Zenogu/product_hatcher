# 契約

前後端、模型策略、圖表與匯出共用的唯一格式。說明與對照表見 [架構總覽](../docs/architecture/README.md)。

| 位置 | 內容 |
|---|---|
| `schemas/` | JSON Schema（draft 2020-12）。欄位、狀態、原因碼只在這裡定義 |
| `api/endpoints.v1.json` | 每個端點的方法、路徑、請求、回應與錯誤碼 |
| `catalog/` | 錯誤碼、結果原因碼與中文說明 |
| `model-tools/tools.v1.json` | Claude 自訂工具的名稱與輸入欄位 |
| `scripts/derive.mjs` | 雜湊、畫面分組、同一動作、座標、圖表統計的參考演算法 |
| `scripts/rules.mjs` | JSON Schema 查不到的跨欄位、跨檔規則 R01～R21 |
| `examples/valid/` | 正確範例，可當開發 fixture；**全部是虛構資料** |
| `examples/invalid/cases.json` | 錯誤範例：正確範例加一個改動，並寫明必須因什麼原因被擋 |

## 驗證

需要 Node 26。在 `contracts/` 內執行：

```powershell
npm ci
npm run validate        # schema、範例、跨檔規則、錯誤碼、端點、模型工具
npm run check:docs      # 文件連結與 C01～C09、PRD 第 6 節對照
npm run examples:build  # 重新產生 examples/valid；產出固定，git diff 應為空
```

錯誤範例的 `expect` 有兩種：`keyword`＋`path` 表示必須由 schema 在該位置擋下；`rules` 表示必須通過 schema，且**恰好**觸發列出的規則。`rehash` 是改動後重算雜湊，讓範例只錯在要測的地方。

## 改版規則

- 欄位、列舉、工具名稱的任何改動都由架構師修改，並同步更新範例。
- 相容的新增升次版號；移除、改名或改變意義升主版號，`$id` 路徑改為 `/v2/`。第一版上線前可直接改 `1.0.0`，但要在交接中說明。
- 讀取端遇到不認得的 `schemaVersion` 必須拒絕，不可猜測。
