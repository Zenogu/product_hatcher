# 模型候選與設定建議

查詢日期：2026-12-24。**以下全是候選。** 未經 T07 以真實 API 驗證影像輸入與工具往返前，不得寫成定案，也不得宣稱品質已驗證。

## 1. 候選

| 用途 | 首選候選 | 對照候選 | 理由 |
|---|---|---|---|
| 操作決策 | `claude-opus-5-6` | `claude-sonnet-5-6` | 官方建議不確定時先用 Opus 5.6；Sonnet 5.6 單價為一半、速度較快，官方列出的用途包含視覺理解與工具使用。操作決策呼叫最多，最值得比較 |
| Persona、任務說明書、完成判定、問題分析、修改計畫 | `claude-opus-5-6` | `claude-sonnet-5-6` | 呼叫次數少，先重視判定品質 |

第一輪不測 Haiku 5.5 與 Fable 5.2：前者官方定位是分類、擷取等大量任務；後者單價較高，等 Opus 5.6 確定不足再考慮。只使用 Claude，不加入第二家供應商。

官方資料（[模型總覽](https://platform.claude.com/docs/en/models/overview)）：

| 模型 | 輸入／輸出（每百萬 token） | 上下文 | 思考 | 預設 effort |
|---|---|---|---|---|
| `claude-opus-5-6` | US$4／US$20 | 1M | 永遠開啟 | medium |
| `claude-sonnet-5-6` | US$2／US$10 | 1M | 永遠開啟 | medium |

**資料保存差異：** Opus 5.6 屬於需要保存資料 30 天的模型；一般 API 帳號已符合，採零資料保存的組織可能收到 400 錯誤。Sonnet 5.6 不在該清單（[來源](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention#model-specific-data-retention-requirements)）。本產品會送出受測網站截圖，介面說明應提到這點。

## 2. 設定候選

| 設定 | 候選值 | 依據 |
|---|---|---|
| effort | 操作 `medium`，判定與分析 `high`，**一律明寫** | 不依賴預設值；T07／T12 比較 |
| `thinking` | 省略，或 `{"type":"adaptive"}` | 兩個候選都不能關閉思考，也不接受 `budget_tokens` |
| `temperature`、`top_p`、`top_k` | 不送 | 會回 400 |
| `tool_choice` | `auto`，並關閉平行工具呼叫 | 強制指定工具會回 400；關閉平行可配合「一回合一個動作」 |
| 工具 | 自訂工具，`strict: true` | 見第 3 節 |
| 非操作步驟的輸出 | `output_config.format` JSON schema | [結構化輸出](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) |
| `max_tokens` | 操作 8,000；其他 16,000 | 候選。需包含思考，依 T07 用量調整 |
| 截圖 | PNG，1280×800，縮放比例 1 | 低於高解析上限（長邊 2,576 px、4,784 視覺 token），不會被縮小，座標可直接對應。尺寸已由 ADR-0002 定案 |

截圖若超出上限會先被縮小，座標因此偏移；建議設定 `"transformations": {"oversized_image": "error"}`，讓尺寸錯誤直接顯現（[座標說明](https://platform.claude.com/docs/en/build-with-claude/vision-coordinates)）。

以上限制見 [Sonnet 5.6 遷移指南](https://platform.claude.com/docs/en/models/sonnet-5-6/migration-guide)；Opus 5.6 對應頁為 [Opus 5.6 遷移指南](https://platform.claude.com/docs/en/models/opus-5-6/migration-guide)，T07 須逐項實測兩者。

## 3. 自訂工具，還是官方瀏覽器工具組

官方有 `browser_toolset_20260801`，由我們的程式執行（[文件](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool)）。**建議第一版用自訂工具：**

- 官方工具組的 `read_page` 可用 `all` 取得視窗外元素；`find` 可用描述找元素；`navigate` 可輸入任意網址；`form_input` 直接設值。這些都可能超出「畫面上看得到」的邊界。成員可以個別停用，但 `read_page` 的篩選參數仍要由執行器攔截。
- 工具組不接受 `strict: true`；自訂工具可以，且動作剛好對應 PRD 的計數方式。
- 工具組定義約多 6,600 個輸入 token。

代價：官方說明工具組的回傳會經過額外的惡意指令分類器；自訂工具不應假設有同樣保護，所以 information-boundary.md 第 4 節的程式防線必須做到。

## 4. 整合時必須處理

1. **對話只能往後加。** 送回思考內容後，若改動先前的系統提示、工具或訊息，兩個候選型號預設都會回 400（[官方說明](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks)）。因此保留全部截圖，不可中途刪除或修改提示；每個 Persona × 任務用新對話，長度自然受限。官方另有 `prefix_mismatch_behavior` 設為 `drop_block`，以及伺服器端 `clear_tool_uses` 兩種 beta 做法；前者會損失品質，後者會使快取失效，都不列為預設，T07 有需要再測。
2. **先看停止原因再讀內容。** `tool_use` 才執行工具，`end_turn` 才採用 JSON。`refusal`、`max_tokens`、`schema_enforcement_failed` 都不可當成正常輸出；後者丟棄後有限次重試。
3. **schema 限制：** 物件要 `additionalProperties: false`；不支援數值上下限，陣列 `minItems` 只支援 0 或 1，字串長度不強制（[規則](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules)）。因此「剛好六位」「3～5 個任務」必須由程式檢查。
4. 可能缺少的值要允許 `null`，避免模型硬填。
5. 單次請求超過 20 張圖時，每張任一邊不可超過 3,000 px；1280×800 符合（[視覺文件](https://platform.claude.com/docs/en/build-with-claude/vision)）。
6. 不自動改用其他模型。若日後啟用備援，必須記錄實際模型，否則同一輪結果不可比較。
7. 提示不要求模型寫出完整思考過程；操作時只要求一句可觀察的理由。

## 5. 用量粗估（算式推估，不是實測）

假設：1280×800 截圖 = ⌈1280/28⌉ × ⌈800/28⌉ = 1,334 token；固定內容 3,000 token；每回合增加 2,000 token；每回合輸出 500 token（含思考）；每任務用滿 30 回合；6 位 × 3 任務 = 18 段對話。

| | 不用快取 | 使用快取（粗估） |
|---|---|---|
| Opus 5.6 | 約 US$79 | 約 US$14.5 |
| Sonnet 5.6 | 約 US$39 | 約 US$7 |

只含操作決策，不含生成、判定與分析。思考 token 可能明顯較多。算式：每段對話累計輸入 Σ(3,000＋2,000k)，k＝1～30，約 1.02M token；快取版以寫入 63K、讀取 0.96M 計，單價為輸入價的 1.25 倍與 5%。**提示快取對成本影響很大，建議 T07 一併驗證。**

## 6. T07 驗證清單

- [ ] 兩個候選都能收截圖、呼叫自訂工具、接收含影像的工具結果，完成至少兩輪往返
- [ ] 點擊座標在已知位置測試點上的誤差
- [ ] 截圖中的繁體中文小字能否正確讀出
- [ ] `strict`、關閉平行工具、effort 各值是否被接受
- [ ] 快取是否命中（`usage.cache_read_input_tokens` 大於 0）
- [ ] 每回合實際 token、時間與費用
- [ ] 記錄 API 版本、SDK 版本、模型 ID、提示版本與日期
