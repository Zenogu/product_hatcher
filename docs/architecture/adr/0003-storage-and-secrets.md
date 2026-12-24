# ADR-0003：本機儲存與機密

狀態：採用

## 決定：一般檔案，不用資料庫

預設位置 `%LOCALAPPDATA%\ux-agent-tester\data`，可用環境變數 `UXT_DATA_DIR` 改變（測試必須改到暫存資料夾）。

```text
data/
├─ projects/<projectId>/project.json
│  ├─ access.png
│  ├─ persona-sets/v<版本>.json
│  └─ task-specs/v<版本>.json
├─ runs/<runId>/
│  ├─ run.json            設定快照與目前狀態
│  ├─ attempts.json
│  ├─ actions.jsonl       只附加
│  ├─ evidence.jsonl      只附加
│  ├─ events.jsonl        只附加
│  ├─ analysis.json
│  ├─ observations/<evidenceId>.json  當時交給模型的完整觀察，只供本機稽核，不匯出
│  └─ evidence/<evidenceId>.png
├─ sources/<sourceId>.json  與 <sourceId>.local.json（絕對路徑，不匯出）
├─ plans/<planId>/v<版本>.json
└─ revisions/<revisionId>/revision.json、copy/、captures/*.png
```

- JSON 檔先寫暫存檔再改名，避免寫到一半損壞。寫入依序排隊；同一資料夾只允許一個產品程序。
- 動作寫兩行：送出前 `in_progress`，結束後同一 `actionId` 的最終結果，讀取時以最後一行為準。截圖先落地，才寫引用它的紀錄。
- `.jsonl` 最後一行若不完整就忽略。
- 第一版沒有刪除功能。重新產生人設或任務時，舊版檔案仍在，但介面不提供還原。
- 啟動時若發現上次未結束的 Run：Run 改為 `failed`／`app_interrupted`，執行中的任務改為 `interrupted`，其餘 `not_run`；`in_progress` 的動作改為 `unknown`，錯誤碼 `interrupted`。

未選 `node:sqlite`：官方仍標示為候選版，且資料量小，用檔案較容易檢查與匯出。

## 決定：機密獨立存放

- 金鑰優先讀環境變數 `ANTHROPIC_API_KEY`；否則由設定頁輸入，以 Windows 使用者帳號加密（DPAPI），存於 `%LOCALAPPDATA%\ux-agent-tester\secrets`，**不在** `data/` 內。可用環境變數 `UXT_SECRETS_DIR` 改變位置（測試必須改到暫存資料夾）。
- 加解密呼叫內建的 `powershell.exe`，機密由標準輸入傳遞，不放在命令列參數。
- 測試帳號以 `credentialRef` 代稱。模型只能說「在這格填帳號／密碼」，實際值由執行器填入，不進模型、事件或匯出。
- 金鑰用 Models API 驗證，不產生模型內容。
- 日誌只記路由、狀態碼、識別碼與錯誤碼，不記請求內容。

限制：能以同一 Windows 帳號執行程式的人仍可解密；這是單人本機工具可接受的界線。
