# 任務結果判定

## 1. 判定順序

判定模型只核對每條成功條件；結果由程式的 `deriveOutcome` 計算。由上到下，第一個成立的就是結果：

1. **所有成功條件都有本次任務的畫面證據** → `completed`
2. **模型、瀏覽器工具或網站連線失敗，使測試無法有效進行** → `execution_error`
3. **缺少任務前提，且有證據** → `blocked_precondition`
4. **其他已嘗試但沒完成** → `not_completed`

完成放最前面，是因為成功畫面若在錯誤或上限之前已保存，後來的錯誤不會抹掉事實。第 30 次操作剛好完成，也算完成。

例：開館時間的畫面已存證，下一步瀏覽器才當掉 → 完成，並保留停止原因 `browser_crashed`（案例 OUT-12、RUL-09）。

任務沒有開始，不套用這四類，維持 `not_run`。人工停止時做到一半的任務是 `interrupted`，`outcome` 為 null：**不列入四類，也不判成敗，即使停止前已有完整成功畫面**。停止後不自動呼叫模型分析，使用者可手動啟動。

## 2. 各結果的必要證據

| 結果 | 必要證據 | 不足以成立的理由 |
|---|---|---|
| `completed` | 每一條成功條件各自對應至少一個證據 ID，且說明畫面上看到什麼；任務期間任何一張已保存的畫面都可以 | 模型自稱完成；只點了送出；只有網址改變；畫面出現「成功」但屬於別的事情 |
| `not_completed` | 程式記錄的停止原因，加上最後畫面；起始條件已確認成立 | 只有模型說「很難用」 |
| `blocked_precondition` | 起始條件檢查失敗的紀錄，或畫面明確顯示需要登入、沒有所需資料、無權限、驗證碼 | 找不到入口；猜測可能需要登入 |
| `execution_error` | 程式記錄的錯誤類型與時間，加上最後可用畫面（如果有） | 按鈕點了沒反應；頁面內的表單驗證訊息 |

## 3. 容易混淆的情況

| 情況 | 判定 | 理由 |
|---|---|---|
| 工具正常點到按鈕，畫面沒反應 | `not_completed` | 工具有效，問題在受測介面 |
| 按鈕停用或被蓋住而點不到 | `not_completed` | 使用者同樣點不到，是介面事實 |
| 工具本身當掉、分頁崩潰、截圖失敗 | `execution_error` | 沒有有效觀察 |
| 網站無法連線、整頁 5xx | `execution_error` | PRD 規定連線問題不列易用性缺陷 |
| 頁面正常，但送出後頁內顯示「發生錯誤，請重試」 | `not_completed` | 可見的介面結果；背後原因只能列為推測 |
| 跳出登入頁，但沒有提供帳號 | `blocked_precondition` | 說明書漏寫這個條件也一樣 |
| 提供的帳號無法登入 | `blocked_precondition` | 條件無效；不猜密碼 |
| 說明書要求已有訂單，畫面寫「目前沒有訂單」 | `blocked_precondition` | 資料前提不成立 |
| 清單空白，看不出是沒資料還是壞掉 | `not_completed`＋`criterion_uncertain` | 證據不足，不猜；最多列待驗證觀察 |
| 出現驗證碼 | `blocked_precondition` | 不繞過存取機制 |
| 已到「必須停止的邊界」 | 依成功條件判定 | 成功條件應寫成停在邊界前就看得到的狀態 |
| 模型拒答或輸出多次無法解析 | `execution_error` | 模型執行問題 |
| 模型只觀察不操作，達到上限 | `execution_error` | 模型執行問題 |
| 模型回合用完 | `not_completed`＋`model_turn_limit` | 無法確定是模型或介面造成 |
| 單一任務超過總時間 | `execution_error`（`attempt_timeout`） | 測試無法有效進行；不把慢直接當成缺陷 |
| 操作後畫面仍在載入 | 任務繼續，該操作記為 `indeterminate` | 由後續操作或上限決定 |

## 4. 判定流程與程式複核

判定模型只看成功條件、操作紀錄與證據，**看不到操作模型的主張與自述理由**；停止原因若來自 Persona 回報，一律改寫成 `persona_ended`。輸出後由程式檢查：

1. 引用的證據 ID 存在，而且屬於同一個 Run、Persona、任務。
2. `completed` 時，每條成功條件都是「符合」且各有證據。
3. 引用的畫面文字，確實出現在該證據保存的可見文字中；純圖像證據標示為「僅圖像」並列入人工抽查。
4. `execution_error` 必須有程式記錄的錯誤，模型不能自行創造。
5. `blocked_precondition` 必須指出缺少哪個條件。

檢查不通過時重試一次。仍不通過：該條件改為 `uncertain` 並標示 `citation_check_failed`，因此**絕不維持 `completed`**；之後照第 1 節的順序計算。

判定模型無法使用時，保留操作紀錄與停止原因，`judgmentStatus` 記為 `failed`，結果是 `execution_error`，不補造判定。中斷與未執行的任務維持 `not_judged`（尚未判定）。

## 5. 需要複查：`reviewReasons`

這是附加標記，不是第五種結果，只會出現在 `not_completed`。原因有六種：條件無法從證據分辨或證據矛盾 `criterion_uncertain`、複核不通過 `citation_check_failed`、放棄得比設定早 `early_give_up`、模型回合用完 `model_turn_limit`、回報缺少條件但證據不足 `blocked_claim_unverified`、測修改版時預覽缺少正式網站的功能 `preview_limited`（依執行器記錄的 `previewLimits`，不由模型判斷）。報告須顯示原因；評估時單獨統計，不可藏進正確率。
