# 目錄與責任

## 目錄

```text
package.json、package-lock.json、tsconfig.json、vite.config.ts、vitest.config.ts、playwright.config.ts
contracts/                 契約（架構師）
prompts/、evals/、docs/ai/  提示、評估、語意規則（AI 科學家）
src/
├─ shared/
│  ├─ generated/           由契約產生的型別，不手改
│  ├─ contracts.ts         載入 schema、建立驗證函式
│  ├─ derive.ts            雜湊、分組、同一動作、座標（同 derive.mjs）
│  └─ chart-data.ts        圖表統計唯一實作
├─ server/
│  ├─ main.ts、app.ts、config.ts、errors.ts
│  ├─ routes/              settings、projects、persona-set、task-spec、runs、reports、changes 各一檔
│  ├─ storage/             檔案讀寫、鎖、啟動復原
│  ├─ secrets/             DPAPI、credentialRef、遮蔽
│  ├─ model/               Claude 連線、重試、工具與輸出驗證、載入提示
│  ├─ browser/             工作階段、觀察、動作、證據、界線
│  ├─ prep/                存取檢查、Persona、任務、確認
│  ├─ runner/              排程、任務迴圈、限制、判定、停止、事件
│  ├─ analysis/            分析與證據檢查
│  ├─ export/              RunExport、ZIP、機密掃描
│  └─ revision/            來源、計畫、副本、檢查、前後截圖、預覽
├─ web/                    操作介面：app、api、pages、components
└─ report/                 報告與圖表元件；線上與離線共用
tests/
├─ unit/、integration/     依 src 結構放置
└─ e2e/
demo-site/                 受控示範站：scenarios/F01～F10，expected/ 為預期結果
```

模組只能經由對方的 `index.ts` 使用。`runner` 可用 `browser`、`model`、`storage`；`browser` 不得引用 `model`、`prep`、`runner`。前端不得引用 `src/server`。

## 責任

| 路徑 | 負責 | 任務 |
|---|---|---|
| 根目錄設定、`src/shared/`、`app.ts`、空的路由檔 | S01 單一負責人 | S01 |
| `server/{storage,secrets}`、`routes/settings.ts`、`errors.ts` | Developer B | T05 |
| `server/model` | Developer B | T05 建立，T07 補完 |
| `server/browser` | Developer B | T07 建立介面，之後只由 T11 修改 |
| `server/prep`、`routes/{projects,persona-set,task-spec}.ts` | Developer B | T08 |
| `server/runner` | Developer B | T13 |
| `server/runs`、`routes/runs.ts` | Developer B | T15 |
| `server/{analysis,export}`、`routes/reports.ts` | Developer B | T16、T18 |
| `server/revision`、`routes/changes.ts` | Developer B | T20、T22 |
| `src/web` | Developer A | T06、T09、T14、T21 |
| `src/report`、`shared/chart-data.ts` | Developer A | T17（`chart-data.ts` 由 S01 移植初版） |
| `demo-site/` 頁面／伺服器與錯誤注入／`expected/` | Developer A／Developer B／AI 科學家 | T10 |
| `prompts/`、`evals/`、`docs/ai/` | AI 科學家 | T04、T12、T19 |

## T08 與 T11 能否平行

**可以，但有三個前提；缺一就依序做 T08 → T11。**

| | T08 Persona／任務生成 | T11 瀏覽器動作與證據 |
|---|---|---|
| 可改 | `server/prep/`、三個路由檔、`tests/**/prep/` | `server/browser/`、`tests/**/browser/` |
| 只能使用 | `browser/index.ts` 的 `openAndObserve()`、`model/`、`storage/` | `secrets/`、`storage/` |

前提：

1. **T05、T07 已合併**，且 T07 固定了下列介面：`openAndObserve(url, options)` 回傳 `ModelObservation`、截圖與存取狀態。T11 可改內部，不可改簽名。
2. **S01 已預先建立並註冊所有路由檔**，T08 不必改 `app.ts`。
3. **T10 至少已有 F01、F06、F09**，T11 才能測試；T08 不需等 T10。

兩者都歸 Developer B，要平行就需要兩個開發 Agent，且仍受「同時最多兩個」限制。

會衝突、平行期間都不准改的共用檔：

- `package.json`、`package-lock.json` 與根目錄設定
- `src/server/app.ts`、`config.ts`、`errors.ts`
- `src/server/browser/index.ts` 的既有匯出（T11 只能新增）
- `src/server/model/`、`src/server/storage/`、`src/server/secrets/`
- `src/shared/`、`contracts/`

需要改動時向協調者提出，由單一負責人先合併，兩邊再更新。語意上的牽連只有一處：T11 改善可見文字收集後，T08 看到的觀察內容可能不同，因此 T11 合併後要重跑一次 T08 的整合測試。

## 其他平行機會

| 組合 | 判斷 |
|---|---|
| T05 與 T06 | 可以，S01 完成後目錄不重疊 |
| T10 與 T05／T06 | 可以，但受兩個 Agent 上限限制 |
| T14 與 T15 | 可以，前者 `src/web`，後者 `server/runner` |
| T17 與 T18 | 不建議；T18 需要 T17 的報告元件 |
| T13 與 T11 | 不可以；T13 依賴 T11 的完整動作 |
