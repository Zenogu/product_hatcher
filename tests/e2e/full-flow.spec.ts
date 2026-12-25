// 整個產品走一遍：真正的前後端、真正的瀏覽器與示範站；只有 Claude 是本機假伺服器。每一步都拿畫面和後端存的資料比對。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startDemoSite, type DemoSite } from "../../demo-site/server.ts";
import type { RunView } from "../../src/shared/generated/api.schema.d.ts";
import type { RunExport } from "../../src/shared/generated/run-export.schema.d.ts";
import type { TaskAttempt } from "../../src/shared/generated/task-attempt.schema.d.ts";
import { startPrepApp } from "../fixtures/web/prep-app.ts";
import { ISSUE } from "../fixtures/web/run-brain.ts";
import { checkLayout, watch } from "./helpers.ts";

test.use({ actionTimeout: 15_000 });
/** 真的開啟網頁：電腦忙碌時一次可能要 45 秒。 */
const SLOW = 120_000, PERSONAS = 6, TASKS = 3, TOTAL = PERSONAS * TASKS;
const main = (page: Page) => page.getByRole("main"), decision = (page: Page) => page.locator(".decision"), title = (page: Page) => page.getByRole("heading", { level: 1 });
const TEXT: Record<string, string> = { completed: "完成", not_completed: "未完成", blocked_precondition: "條件不足", execution_error: "執行錯誤", interrupted: "中斷", not_run: "未執行", running: "測試中", pending: "等待中" };

let app: Awaited<ReturnType<typeof startPrepApp>>, site: DemoSite;
test.beforeAll(async () => { test.setTimeout(SLOW); [app, site] = await Promise.all([startPrepApp({ realBrowser: true }), startDemoSite()]); await app.set({ tasks: "library" }); });
test.afterAll(async () => { test.setTimeout(SLOW); await Promise.all([app?.close(), site?.close()]); });

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${app.url}/api/v1${path}`), body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body as T;
}
const saved = (runId: string, file: string) => JSON.parse(readFileSync(join(app.data, "runs", runId, file), "utf8"));
const attemptsOf = (view: Pick<RunView, "attempts">) => [...(view.attempts as unknown as TaskAttempt[])].sort((a, b) => a.order - b.order);
/** 後端的結果，排成畫面表格的樣子。 */
const expected = (attempts: readonly TaskAttempt[]) => Array.from({ length: PERSONAS }, (_, i) => attempts.slice(i * TASKS, (i + 1) * TASKS).map((a) => TEXT[a.scheduleStatus === "finished" ? a.outcome! : a.scheduleStatus]!));
const shown = (page: Page) => page.locator(".run-matrix tbody tr").evaluateAll((lines) => lines.map((line) => [...line.querySelectorAll("td")].map((cell) => cell.textContent)));

/** 被拒絕的請求。人設與任務還沒產生時，後端依契約回 404；其他都算錯誤。 */
const NOT_YET = /^404 GET \/api\/v1\/projects\/prj_[\w-]+\/(persona-set|task-spec)$/;
function refusals(page: Page): string[] {
  const list: string[] = [];
  page.on("response", (r) => { if (r.status() >= 400) list.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
  return list;
}
async function prepare(page: Page, name: string) {
  await page.goto(`${app.url}/projects/new`);
  await page.getByRole("textbox", { name: /^網址/ }).fill(site.url("F01"));
  await page.getByRole("textbox", { name: /^專案名稱/ }).fill(name);
  await page.getByRole("textbox", { name: /^簡介/ }).fill("社區圖書館網站，主要給附近居民查開放時間與活動。");
  await page.getByRole("button", { name: "檢查網址" }).click();
  await expect(title(page)).toHaveText("網址檢查結果", { timeout: SLOW });
  await page.getByRole("button", { name: "產生人設" }).click();
  await expect(page.getByRole("article")).toHaveCount(PERSONAS, { timeout: SLOW });
  await page.getByRole("button", { name: "確認並產生任務" }).click();
  await page.getByRole("button", { name: "確認說明書" }).click({ timeout: SLOW });
}
async function start(page: Page): Promise<string> {
  await decision(page).getByRole("button", { name: "開始測試" }).click();
  await expect(page).toHaveURL(/\/run\/run_[\w-]+$/, { timeout: SLOW });
  return page.url().split("/").at(-1)!;
}
/** 停在指定的任務時，畫面必須和後端一樣。 */
async function checkHeld(page: Page, runId: string, order: number) {
  await expect(main(page)).toContainText(`第 ${order} 項`, { timeout: SLOW });
  await expect(main(page)).toContainText("已操作 1 次", { timeout: SLOW }); // 開啟起始頁要一點時間
  const view = await get<RunView>(`/runs/${runId}`), attempts = attemptsOf(view);
  expect(view.progress).toMatchObject({ currentAttemptId: attempts[order - 1]!.attemptId, currentActionCount: 1, counts: { finished: order - 1, running: 1, pending: TOTAL - order } });
  await expect.poll(() => shown(page)).toEqual(expected(attempts));
  await expect(main(page)).toContainText(`已結束 ${order - 1}／${TOTAL}・等待中 ${TOTAL - order}`);
}

test("建立專案 → 檢查網址 → 人設 → 任務 → 測試 → 分析 → 報告", async ({ page }) => {
  test.setTimeout(900_000);
  const seen = watch(page), refused = refusals(page);
  await prepare(page, "圖書館全程");
  await app.set({ holdAttempt: 5, holdAnalysis: true });
  const runId = await start(page), projectId = new URL(page.url()).pathname.split("/")[2]!;

  // 中途：最新畫面是真的截圖；重新整理後進度仍然正確。
  await checkHeld(page, runId, 5);
  await expect(main(page).locator(".run-activity tbody tr").first()).toContainText("點擊「館藏查詢」");
  await expect.poll(() => page.getByRole("img", { name: /測試畫面/ }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1280);
  await checkLayout(page, "full-running");
  await page.reload();
  await checkHeld(page, runId, 5);
  await app.set({ holdAttempt: null });

  // 跑完：自動開始分析一次，每一項都和存檔相同。
  await expect(title(page)).toHaveText("測試已跑完", { timeout: 600_000 });
  await expect(main(page)).toContainText("正在整理問題與建議");
  const ended = await get<RunView>(`/runs/${runId}`), attempts = attemptsOf(ended);
  expect(ended.run).toMatchObject({ status: "completed", analysisStatus: "running", error: null });
  expect(saved(runId, "attempts.json")).toEqual(ended.attempts);
  expect(expected(attempts)).toEqual(Array.from({ length: PERSONAS }, () => ["完成", "未完成", "完成"]));
  await expect.poll(() => shown(page)).toEqual(expected(attempts));
  await expect(main(page)).toContainText(`已結束 ${TOTAL}`);
  await checkLayout(page, "full-analyzing");

  // 分析完成後自動到報告。
  await app.set({ holdAnalysis: false });
  await expect(page).toHaveURL(`${app.url}/projects/${projectId}/report/${runId}`, { timeout: SLOW });
  await expect(main(page)).toContainText("問題清單（1）");
  const report = await get<RunExport>(`/runs/${runId}/report`);
  expect(report).toMatchObject({ completeness: "full", analysis: { status: "completed", issues: [{ title: ISSUE, severity: "blocker" }] } });
  expect(report.attempts).toEqual(ended.attempts);
  await checkReport(page, report);
  await expect(main(page).getByRole("article").filter({ hasText: ISSUE })).toContainText("阻斷");
  await checkLayout(page, "full-report");
  await page.getByRole("button", { name: /^看證據/ }).click();
  await expect.poll(() => main(page).getByRole("img").first().evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1280);
  await checkLayout(page, "full-report-issue");

  // 總覽的次數也來自同一份紀錄。
  await page.locator(".nav").getByRole("link", { name: "專案總覽" }).click();
  await expect(page.locator(".history tbody tr")).toContainText(["完成 12・未完成 6"]);
  expect(await app.seen()).toMatchObject({ analyses: 1, problems: [] });
  expect(seen).toMatchObject({ problems: [], external: [] });
  expect(refused.filter((r) => !NOT_YET.test(r))).toEqual([]);
});

test("中途停止：另一個專案不能同時開始；保留已完成的結果，看部分報告", async ({ page }) => {
  test.setTimeout(600_000);
  const seen = watch(page), refused = refusals(page), before = await app.seen();
  await prepare(page, "先開始的專案");
  await app.set({ holdAttempt: 2 });
  const runId = await start(page), running = page.url();
  await checkHeld(page, runId, 2);

  await prepare(page, "等待的專案");
  await expect(main(page)).toContainText("另一輪測試還在執行");
  await expect(main(page)).toContainText("先開始的專案");
  await expect(page.getByRole("button", { name: "開始測試" })).toHaveCount(0);
  await decision(page).getByRole("link", { name: "查看執行中的測試" }).click();
  await expect(page).toHaveURL(running);
  await checkHeld(page, runId, 2);

  await page.getByRole("button", { name: "停止測試" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "停止測試" }).click();
  await expect(title(page)).toHaveText(/^測試已停止/, { timeout: SLOW });
  const view = await get<RunView>(`/runs/${runId}`), attempts = attemptsOf(view);
  expect(view.run).toMatchObject({ status: "stopped", stopReason: "user_stopped", analysisStatus: "not_started" });
  expect(saved(runId, "attempts.json")).toEqual(view.attempts);
  expect(expected(attempts).flat()).toEqual(["完成", "中斷", ...Array.from({ length: TOTAL - 2 }, () => "未執行")]);
  await expect.poll(() => shown(page)).toEqual(expected(attempts));
  await expect(main(page)).toContainText(`已結束 1・中斷 1・未執行 ${TOTAL - 2}`);
  await checkLayout(page, "full-stopped");

  await decision(page).getByRole("link", { name: "看部分報告" }).click();
  await expect(page).toHaveURL(running.replace("/run/", "/report/"));
  await expect(main(page)).toContainText("因為停止後不會自動分析");
  const report = await get<RunExport>(`/runs/${runId}/report`);
  expect(report).toMatchObject({ completeness: "partial", analysis: { status: "not_started" } });
  expect(report.attempts).toEqual(view.attempts);
  await checkReport(page, report);
  await checkLayout(page, "full-report-partial");
  const after = await app.seen();
  expect(after.analyses).toBe(before.analyses); // 停止後沒有自動分析
  expect(after.problems).toEqual([]);
  expect(seen).toMatchObject({ problems: [], external: [] });
  expect(refused.filter((r) => !NOT_YET.test(r))).toEqual([]);
});

/** 報告的次數與每一格結果，以及契約的跨檔規則（R01～R23）。 */
async function checkReport(page: Page, report: RunExport) {
  const rules: any = await import(new URL("../../contracts/scripts/rules.mjs", import.meta.url).href), found = rules.collector();
  rules.bundleRules(report, found);
  expect(found.errors).toEqual([]);
  const cells = expected(attemptsOf(report as unknown as RunView)), flat = cells.flat();
  for (const text of new Set(flat)) await expect(main(page).locator(".counts > div").filter({ has: page.getByText(text, { exact: true }) })).toContainText(`${flat.filter((t) => t === text).length}／${TOTAL}`);
  const rows = main(page).getByRole("table", { name: "每位人設在每個任務的結果" }).locator("tbody tr");
  await expect(rows).toHaveCount(PERSONAS);
  expect(await rows.evaluateAll((lines) => lines.map((line) => [...line.querySelectorAll("td button > :nth-child(2)")].map((tag) => tag.textContent!.trim())))).toEqual(cells);
}
