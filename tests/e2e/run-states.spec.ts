// 執行畫面的每一個狀態：攔截 API、假的進度事件、三種寬度檢查版面。真正的事件連線在 run-flow.spec.ts。
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { RunSummary, RunView } from "../../src/shared/generated/api.schema.d.ts";
import { contractError, SETTINGS } from "../fixtures/web/contract.ts";
import { mockApi, ok, type Handlers } from "../fixtures/web/mock-api.ts";
import { samplePng } from "../fixtures/web/png.ts";
import { personas, project, tasks } from "../fixtures/web/prep-data.ts";
import { action, analysisEvent, changes, fakeEvents, RUN_ID, runView, scroll, statusEvent, summary } from "../fixtures/web/run-data.ts";
import * as reports from "../unit/report/fixtures.ts";
import { checkLayout as checkViewport, watch, WIDTHS } from "./helpers.ts";

test.use({ actionTimeout: 10_000 });
test.describe.configure({ mode: "parallel" });

const PNG = samplePng(1280, 800), AT = "/projects/prj_demo", RUN = `${AT}/run/${RUN_ID}`, REPORT = `${AT}/report/${RUN_ID}`;
const main = (page: Page) => page.getByRole("main"), decision = (page: Page) => page.locator(".decision"), title = (page: Page) => page.getByRole("heading", { level: 1 });
const spoken = (page: Page) => page.locator("[data-run-status]");
const cell = (page: Page, persona: string, task: number) => page.getByRole("row", { name: new RegExp(`^${persona}`) }).getByRole("cell").nth(task - 1);

/** 執行畫面比一個視窗長，另存整頁截圖才看得到矩陣。 */
async function checkLayout(page: Page, name: string) {
  await checkViewport(page, name);
  if (!process.env.UXT_SHOTS) return;
  for (const { width, height } of WIDTHS) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: join(process.env.UXT_SHOTS, `full-${name}-${width}.png`), fullPage: true, animations: "disabled" });
  }
}

type Data = { view: RunView; runs: RunSummary[] };
async function open(page: Page, view: RunView, handlers: Handlers = {}, path = RUN) {
  const data: Data = { view, runs: [summary(view.run.status)] }, seen = watch(page), events = await fakeEvents(page);
  events.from(view.lastEventSeq);
  const api = await mockApi(page, {
    getSettings: () => ok(SETTINGS.saved), listCredentials: () => ok({ items: [] }), listProjects: () => ok({ items: [project()] }), getProject: () => ok(project()), getPersonaSet: () => ok(personas({ status: "confirmed" })),
    getTaskSpec: () => ok(tasks({ status: "confirmed" })), listRuns: () => ok({ items: data.runs }), getRun: () => ok(data.view), getEvidenceImage: () => ({ status: 200, png: PNG }), getReport: () => ok(reports.example("run_full")), listChanges: () => ok({ items: [] }), ...handlers,
  });
  await page.goto(path);
  await expect(title(page)).toBeVisible();
  await expect(main(page).locator(".loading")).toHaveCount(0);
  return { data, api, events, done: () => { expect(api.problems).toEqual([]); expect(seen).toMatchObject({ problems: [], external: [] }); } };
}

test("開始測試：只送出一次，帶已確認的版本，成功後前往進度", async ({ page }) => {
  let finish = () => {};
  const s = await open(page, runView({ status: "pending", finished: 0, now: null }), { createRun: async () => { await new Promise<void>((resolve) => { finish = resolve; }); return ok(s.data.view, 201); } }, `${AT}/tasks`);
  await expect(decision(page).getByRole("link", { name: "查看執行中的測試" })).toBeVisible();
  s.data.runs = [];
  await page.getByRole("button", { name: "重新檢查" }).click();
  await expect(decision(page)).toContainText("費用由你的 Claude 帳號支付");
  await checkLayout(page, "start-ready");
  const button = page.getByRole("button", { name: "開始測試" });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Enter");
  finish();
  await expect(page).toHaveURL(RUN);
  await expect(title(page)).toHaveText("準備開始測試");
  await expect(title(page)).toBeFocused();
  expect(s.api.calls.filter((c) => c.id === "createRun").map((c) => c.body)).toEqual([{ projectId: "prj_demo", target: { kind: "project_url" }, personaSetVersion: 1, taskSpecVersion: 1, limits: null, baseRunId: null }]);
  await checkLayout(page, "run-pending");
  s.done();
});

test("沒有金鑰不能開始；版本過期請使用者載入最新內容；沒有回應時不說沒開始", async ({ page }) => {
  let settings = SETTINGS.none, reply: () => ReturnType<typeof contractError> | "offline" = () => contractError("task_spec_needs_review");
  const s = await open(page, runView(), { getSettings: () => ok(settings), createRun: () => reply() }, `${AT}/run`);
  s.data.runs = [];
  await page.goto(`${AT}/tasks`);
  await expect(page.getByRole("button", { name: "開始測試" })).toBeDisabled();
  await expect(decision(page)).toContainText("先設定金鑰");
  await checkLayout(page, "start-no-key");
  settings = SETTINGS.saved;
  await page.reload();
  await page.getByRole("button", { name: "開始測試" }).click();
  await expect(page.getByRole("alert")).toContainText("剛才的開始測試沒有送出");
  await page.getByRole("button", { name: "載入最新內容" }).click();
  reply = () => "offline";
  await page.getByRole("button", { name: "開始測試" }).click();
  await expect(page.getByRole("alert")).toContainText("不確定是否已完成");
  s.done();
});

const OTHER = project({ projectId: "prj_other", name: "社區中心" });
for (const when of ["打開頁面時", "按下開始時"] as const) {
  test(`別的專案正在測試（${when}）：說明原因並能前往`, async ({ page }) => {
    let busy = when === "打開頁面時";
    const listRuns: Handlers[string] = () => ok({ items: [] });
    const s = await open(page, runView(), { listRuns, listProjects: () => ok({ items: [project(), OTHER] }), createRun: () => { busy = true; return contractError("run_already_active"); } }, AT);
    // 清單依專案分開，要看網址才知道是哪一個。
    await page.route("**/api/v1/projects/prj_other/runs", (route) => route.fulfill({ json: { items: busy ? [summary("running", { projectId: "prj_other", runId: "run_other" })] : [] } }));
    await page.goto(`${AT}/tasks`);
    if (when === "按下開始時") await page.getByRole("button", { name: "開始測試" }).click();
    await expect(page.getByRole("alert")).toContainText("正在測試的專案：社區中心。一次只能跑一輪。");
    await expect(page.getByRole("button", { name: "開始測試" })).toHaveCount(0);
    await expect(decision(page).getByRole("link", { name: "查看執行中的測試" })).toHaveAttribute("href", "/projects/prj_other/run/run_other");
    await checkLayout(page, `start-busy-other-${busy && when === "打開頁面時" ? "open" : "click"}`);
    busy = false;
    await page.getByRole("button", { name: "重新檢查" }).click();
    await expect(page.getByRole("button", { name: "開始測試" })).toBeEnabled();
    s.done();
  });
}

test("進行中：矩陣、目前操作、最新畫面與操作次數都跟著後端更新", async ({ page }) => {
  const before = runView(), s = await open(page, before);
  await expect(title(page)).toHaveText("測試進行中");
  await expect(main(page)).toContainText("第 3 位人設・第 8 項");
  await expect(main(page)).toContainText("已結束 7／18・等待中 10");
  await expect(main(page)).toContainText("這一項還沒有操作。");
  await expect(spoken(page)).toHaveText("正在進行第 8 項，共 18 項：常來借書的讀者，任務 2「預約活動」。已結束 7 項。");
  await expect(page.locator(".run-big")).toHaveText(/\d+ 分 \d\d 秒$/);

  const secret = action(1, { kind: "type_text", params: { sensitive: true, text: null, credentialRef: "cred_a", credentialField: "password", clearFirst: true }, click: null });
  await s.events.send(
    { type: "action.recorded", data: { action: secret } }, { type: "action.recorded", data: { action: scroll(2) } },
    { type: "action.recorded", data: { action: action(3, { target: { ...action(3).target!, label: null } }) } }, { type: "action.recorded", data: { action: action(4, { stateChanged: false, progressResult: "no_progress", noProgressStreak: 1 }) } },
    { type: "progress.updated", data: { ...before.progress, currentActionCount: 4 } },
  );
  await expect(main(page)).toContainText("任務 2「預約活動」・正在操作");
  await expect(main(page)).toContainText("已操作 4 次，最多 30 次");
  const rows = page.getByRole("table").filter({ hasText: "次序" }).getByRole("row");
  await expect(rows.nth(1)).toContainText("畫面沒有改變");
  await expect(rows.nth(2)).toContainText("沒有文字的位置");
  await expect(rows.nth(3)).toContainText("捲動");
  await expect(rows.nth(4)).toContainText("已填入測試帳號資料");
  const image = page.getByRole("img", { name: "操作 4 之後的測試畫面" });
  await expect(image).toHaveAttribute("src", `/api/v1/runs/${RUN_ID}/evidence/evd_live-5`);
  expect(await image.evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth)).toBe(1280);
  await checkLayout(page, "run-running");

  const next = runView({ finished: 8, review: true });
  await s.events.send(...changes(before, next));
  await expect(main(page)).toContainText("第 3 位人設・第 9 項");
  await expect(cell(page, "常來借書的讀者", 2)).toHaveText("完成");
  await expect(cell(page, "常來借書的讀者", 3)).toHaveText("測試中");
  await expect(cell(page, "初次使用的居民", 2)).toContainText("需人工複核");
  await expect(cell(page, "初次使用的居民", 3)).toHaveText("條件不足");
  await expect(spoken(page)).toContainText("第 9 項");
  await expect(page.getByRole("img", { name: /測試畫面/ })).toHaveCount(0); // 上一項的畫面不冒充這一項
  s.done();
});

test("重新整理後以後端狀態為準，並說明較早的操作不在這裡；五個任務也不破版", async ({ page }) => {
  const s = await open(page, runView({ tasks: 5, finished: 12, progress: { currentActionCount: 6 } }));
  await page.reload();
  await expect(main(page)).toContainText("已操作 6 次，最多 30 次");
  await expect(main(page)).toContainText("已結束 12／30");
  await expect(main(page)).toContainText("打開這頁之前的操作不會列在這裡");
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(7);
  await checkLayout(page, "run-five-tasks");
  s.done();
});

test("畫面證據讀不到：說明原因，不放替代圖", async ({ page }) => {
  const s = await open(page, runView(), { getEvidenceImage: () => contractError("not_found") });
  await s.events.send({ type: "action.recorded", data: { action: action(1, { status: "unknown", error: { code: "browser_error", message: "測試瀏覽器沒有回應。" }, stateChanged: null, settled: false, afterEvidenceId: null, urlAfter: null, progressResult: "indeterminate" }) } });
  await expect(main(page)).toContainText("畫面證據無法讀取。");
  await expect(main(page)).toContainText("操作 1 之前的測試畫面（沒有操作後畫面）");
  await expect(main(page)).toContainText("已送出，但無法確認結果");
  await expect(main(page).getByRole("img")).toHaveCount(0);
  s.done();
});

test("開始時間由後端提供：事件沒有帶時間時重新讀取", async ({ page }) => {
  const s = await open(page, runView({ status: "pending", finished: 0, now: null, seq: 0 }));
  await expect(page.locator(".run-big")).toHaveText("準備中");
  s.data.view = runView({ finished: 0, seq: 1 });
  await s.events.send(statusEvent("running"));
  await expect(page.locator(".run-big")).toHaveText(/秒$/);
  s.done();
});

test("停止：鍵盤操作、說明影響、停止中、已停止，不自動分析", async ({ page }) => {
  const before = runView(), s = await open(page, before, { stopRun: () => ok({ ...before, run: { ...before.run, status: "stopping", stopRequestedAt: "2026-12-24T03:17:50Z" }, progress: { ...before.progress, stage: "stopping" } }, 202) });
  const button = page.getByRole("button", { name: "停止測試" }), dialog = page.getByRole("dialog");
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("button", { name: "繼續測試" })).toBeFocused(); // 預設不會誤停
  await expect(dialog).toContainText("已結束的 7 項");
  await expect(dialog).toContainText("剩下 10 項標示「未執行」");
  await checkLayout(page, "run-stop");
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  expect(s.api.count("stopRun")).toBe(0);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");

  // 後端已接受，事件還沒到：立刻顯示停止中。
  await expect(title(page)).toHaveText("正在停止");
  await expect(title(page)).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止中" })).toBeDisabled();
  await expect(spoken(page)).toHaveText("正在停止，不會再開始新的操作。");
  await s.events.send({ type: "action.recorded", data: { action: action(1) } });
  await expect(main(page)).not.toContainText("最近的操作");
  await checkLayout(page, "run-stopping");

  const after = runView({ status: "stopped", now: "interrupted", seq: 99 });
  s.data.view = after; s.data.runs = [summary("stopped")];
  await s.events.send(statusEvent("stopping"), ...changes(before, after), statusEvent("stopped", "user_stopped"));
  await expect(title(page)).toContainText("測試已停止");
  await expect(main(page)).toContainText("由你停止・12/24 11:18");
  await expect(main(page)).toContainText("已結束 7・中斷 1・未執行 10");
  await expect(cell(page, "常來借書的讀者", 2)).toHaveText("中斷");
  await expect(cell(page, "謹慎的志工", 3)).toHaveText("未執行");
  await expect(spoken(page)).toHaveText("測試已停止。已結束 7・中斷 1・未執行 10。");
  await expect(decision(page).getByRole("link", { name: "看部分報告" })).toHaveAttribute("href", REPORT);
  await checkLayout(page, "run-stopped");
  expect(s.api.count("stopRun")).toBe(1);
  expect(s.api.count("analyzeRun")).toBe(0);
  await page.reload();
  await expect(title(page)).toContainText("測試已停止");
  await expect(page).toHaveURL(RUN);
  s.done();
});

test("停止沒有收到回覆：說明不確定，可以再按；測試剛好結束就關閉視窗", async ({ page }) => {
  let reply: () => ReturnType<typeof contractError> | "offline" = () => "offline";
  const s = await open(page, runView(), { stopRun: () => reply() }), dialog = page.getByRole("dialog");
  await page.getByRole("button", { name: "停止測試" }).click();
  await dialog.getByRole("button", { name: "停止測試" }).click();
  await expect(dialog.getByRole("alert")).toContainText("不確定是否已送出停止");
  await checkLayout(page, "run-stop-uncertain");
  reply = () => contractError("run_not_active");
  await dialog.getByRole("button", { name: "停止測試" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(title(page)).toHaveText("測試進行中"); // 沒有收到結束事件前，不自行宣告結束
  s.done();
});

test("開著停止視窗時測試已結束：關閉視窗並顯示結果", async ({ page }) => {
  const before = runView({ finished: 17 }), after = runView({ status: "completed", finished: 18, now: null }), s = await open(page, before);
  await page.getByRole("button", { name: "停止測試" }).click();
  await s.events.send(...changes(before, after), statusEvent("completed"));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(title(page)).toHaveText("測試已跑完");
  s.done();
});

test("斷線：保留最後狀態、不能停止；恢復後繼續", async ({ page }) => {
  const s = await open(page, runView());
  await s.events.drop();
  await expect(main(page)).toContainText("進度暫時無法更新");
  await expect(page.getByRole("button", { name: "停止測試" })).toBeDisabled();
  await expect(main(page)).toContainText("最後收到的狀態");
  await expect(cell(page, "初次使用的居民", 1)).toHaveText("完成");
  await expect(spoken(page)).toHaveText("進度暫時無法更新，正在重新連線。");
  await checkLayout(page, "run-disconnected");
  await s.events.restore();
  await expect(main(page)).not.toContainText("進度暫時無法更新");
  await expect(page.getByRole("button", { name: "停止測試" })).toBeEnabled();
  s.done();
});

const ERRORS = [
  ["quota", "run_failed", "model_quota_exceeded", "請到 Claude 主控台確認額度。", "Claude 額度不足", "準備重新測試"],
  ["auth", "run_failed", "model_auth_failed", "金鑰無效或沒有權限，請更換金鑰。", "Claude 金鑰無效", "前往 Claude 設定"],
  ["site", "run_failed", "site_unreachable", "請先用一般瀏覽器確認網站能不能開啟。", "網站無法連線", "準備重新測試"],
] as const;
for (const [name, stopReason, code, advice, heading, next] of ERRORS) {
  test(`整輪中止：${heading}`, async ({ page }) => {
    const error = { code, message: heading }, before = runView(), after = runView({ status: "failed", now: "error", run: { stopReason, error } }), s = await open(page, before);
    s.data.view = after;
    await s.events.send(...changes(before, after), statusEvent("failed", stopReason, error));
    await expect(title(page)).toContainText("測試中止");
    await expect(main(page)).toContainText(heading);
    await expect(main(page)).toContainText(advice);
    await expect(cell(page, "常來借書的讀者", 2)).toHaveText("執行錯誤");
    await expect(cell(page, "常來借書的讀者", 3)).toHaveText("未執行");
    await expect(spoken(page)).toContainText(`測試中止：${heading}`);
    await expect(decision(page).getByRole("link", { name: next })).toBeVisible();
    await expect(decision(page).getByRole("link", { name: "看部分報告" })).toHaveAttribute("href", REPORT);
    await checkLayout(page, `run-failed-${name}`);
    s.done();
  });
}

test("工具曾在途中關閉：進行中的項目是中斷", async ({ page }) => {
  const s = await open(page, runView({ status: "failed", now: "interrupted", run: { stopReason: "app_interrupted", error: { code: "app_interrupted", message: "本工具在測試途中關閉。" } } }));
  await expect(main(page)).toContainText("上次本工具在測試途中關閉");
  await expect(cell(page, "常來借書的讀者", 2)).toHaveText("中斷");
  await checkLayout(page, "run-interrupted");
  s.done();
});

test("跑完後分析中，分析完成自動前往報告；之後打開這頁不會被帶走", async ({ page }) => {
  const before = runView({ finished: 17 }), after = runView({ status: "completed", finished: 18, now: null }), s = await open(page, before);
  s.data.view = { ...after, lastEventSeq: 99 }; s.data.runs = [summary("completed")];
  await s.events.send(...changes(before, after), statusEvent("completed"), analysisEvent("running"));
  await expect(main(page)).toContainText("正在整理問題與建議");
  await expect(spoken(page)).toHaveText("測試已跑完。已結束 18。正在整理問題與建議。");
  await expect(page).toHaveURL(RUN);
  await checkLayout(page, "run-analyzing");
  s.data.view = runView({ status: "completed", finished: 18, now: null, run: { analysisStatus: "completed" } });
  await s.events.send(analysisEvent("completed"));
  await expect(page).toHaveURL(REPORT);
  await page.goBack();
  await expect(title(page)).toHaveText("測試已跑完");
  await expect(decision(page).getByRole("link", { name: "看報告" })).toHaveAttribute("href", REPORT);
  await checkLayout(page, "run-completed");
  await expect(page).toHaveURL(RUN);
  s.done();
});

test("分析失敗：說明原因、可重試一次，不重跑測試", async ({ page }) => {
  const report = reports.analysisFailed();
  let refuse = true;
  const s = await open(page, runView({ status: "completed", finished: 18, now: null, run: { analysisStatus: "failed" } }), { getReport: () => ok(report), analyzeRun: () => (refuse ? contractError("api_key_missing") : ok({ ...reports.analyzing().analysis }, 202)) });
  await expect(main(page)).toContainText("目前連不上 Claude。");
  await expect(decision(page)).toContainText("費用由你的 Claude 帳號支付");
  await checkLayout(page, "run-analysis-failed");
  await page.getByRole("button", { name: "重新分析" }).click();
  await expect(page.getByRole("alert")).toContainText("尚未設定 Claude API 金鑰");
  await expect(page.getByRole("link", { name: "前往設定" })).toBeVisible();
  refuse = false;
  await page.getByRole("button", { name: "重新分析" }).click();
  await expect(main(page)).toContainText("正在整理問題與建議");
  await s.events.send(analysisEvent("running"), analysisEvent("failed", "目前連不上 Claude。"));
  await expect(page.getByRole("button", { name: "重新分析" })).toBeEnabled();
  expect(s.api.count("analyzeRun")).toBe(2);
  expect(s.api.count("createRun")).toBe(0);
  s.done();
});

test("分析一直沒有開始：先說明費用才開始", async ({ page }) => {
  const s = await open(page, runView({ status: "completed", finished: 18, now: null }), { analyzeRun: () => ok({ ...reports.analyzing().analysis }, 202) });
  await page.getByRole("button", { name: "開始分析" }).click();
  await expect(page.getByRole("dialog")).toContainText("這裡無法預估金額");
  await checkLayout(page, "run-analyze-confirm");
  await page.getByRole("dialog").getByRole("button", { name: "開始分析" }).click();
  await expect(main(page)).toContainText("正在整理問題與建議");
  s.done();
});

test("沒有指定哪一輪：看最近一輪；還沒有測試與找不到這一輪都有說明", async ({ page }) => {
  const s = await open(page, runView(), {}, `${AT}/run`);
  await expect(title(page)).toHaveText("測試進行中");
  s.data.runs = [];
  await page.reload();
  await expect(main(page)).toContainText("還沒有測試");
  await checkLayout(page, "run-none");
  s.data.view = { ...s.data.view, run: { ...s.data.view.run, projectId: "prj_other" } };
  await page.goto(RUN);
  await expect(title(page)).toHaveText("找不到這一輪測試");
  await checkLayout(page, "run-missing");
  s.done();
});

test("一開始就讀不到：說明並自動恢復", async ({ page }) => {
  let down = true;
  const s = await open(page, runView(), { getRun: () => (down ? "offline" : ok(runView())) });
  await expect(page.getByRole("alert")).toContainText("正在自動重試");
  await checkLayout(page, "run-unreadable");
  down = false;
  await expect(title(page)).toHaveText("測試進行中");
  s.done();
});

test("總覽：執行中可看進度，結束的可看報告", async ({ page }) => {
  const s = await open(page, runView(), {}, AT);
  await expect(decision(page).getByRole("link", { name: "看進度" })).toBeVisible();
  await expect(page.getByRole("table").getByRole("link", { name: /^看進度/ })).toHaveAttribute("href", RUN);
  await checkLayout(page, "overview-running");
  s.data.runs = [summary("stopped")];
  await page.reload();
  await expect(page.getByRole("table").getByRole("link", { name: /^看報告/ })).toHaveAttribute("href", REPORT);
  s.done();
});
