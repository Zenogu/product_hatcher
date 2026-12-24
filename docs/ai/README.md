# AI 方法規格（T04）

版本：2.0.0（2026-12-24，G0 收斂後）　狀態：**規格完成，尚未做任何模型實測**

依據：[PRD](../../PRD.md)、[實作計畫](../../IMPLEMENTATION_PLAN.md)、[決策 0001](../decisions/0001-mvp-scope-and-design.md)、[決策 0002](../decisions/0002-g0-contract-convergence.md)、[決策 0003](../decisions/0003-ux-contract-gaps.md)。

| 文件 | 回答的問題 |
|---|---|
| [persona-strategy.md](persona-strategy.md) | 六位 Persona 的差異怎麼變成可檢查的行為 |
| [information-boundary.md](information-boundary.md) | 每個模型步驟能看什麼、不能看什麼 |
| [action-and-progress-rules.md](action-and-progress-rules.md) | 什麼算同一動作、什麼算沒有進展 |
| [outcome-rules.md](outcome-rules.md) | 四種任務結果怎麼判、要什麼證據 |
| [issue-classification.md](issue-classification.md) | 問題怎麼分級、推測放哪裡 |
| [model-settings.md](model-settings.md) | 候選模型與設定，附官方來源 |
| [contract-needs.md](contract-needs.md) | 每項需求最後放在契約哪裡 |
| [prompt-leak-review.md](prompt-leak-review.md) | 提示逐份人工檢查是否洩露答案 |
| [evaluation.md](evaluation.md) | 怎麼用真實 Claude 跑 45 個模型案例、人工評分並看結果 |

提示在 [`prompts/`](../../prompts/README.md)，評估門檻與案例在 [`evals/`](../../evals/README.md)。

## 三個基本原則

1. **程式管得住的事不交給模型。** 計數、上限、同一動作、沒有進展、證據是否存在，都由程式決定。
2. **模型說的話只是主張。** 操作模型說「完成了」不等於完成；要由獨立的判定步驟引用已保存的畫面。
3. **看得到才算數。** 真人使用者在畫面上看不到的東西，操作模型也不能知道。

## 名稱約定

所有欄位、工具、原因碼與提示名稱都以 [`contracts/`](../../contracts/README.md) 為唯一正式來源；使用不存在的名稱時，`node evals/check-cases.mjs` 會失敗。執行細節見 [執行規則](../architecture/runtime-rules.md)。文中標示「候選值」的數字，都要經 T07／T12 實測才能定稿。
