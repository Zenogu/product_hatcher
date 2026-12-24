// 線上報告與匯出頁的每個狀態：攔截 API、三種寬度檢查版面。報告元件本身的內容在 report.spec.ts。
import { expect, test, type Page } from "@playwright/test";
import type { RunExport } from "../../src/shared/generated/run-export.schema.d.ts";
import { contractError } from "../fixtures/web/contract.ts";
import { mockApi, ok, type Handlers } from "../fixtures/web/mock-api.ts";
import { samplePng } from "../fixtures/web/png.ts";
import { personas, project, RUNS, tasks } from "../fixtures/web/prep-data.ts";
import * as cases from "../unit/report/fixtures.ts";
import { checkLayout, watch } from "./helpers.ts";

test.use({ actionTimeout: 10_000 });
test.describe.configure({ mode: "parallel" });
const PNG = samplePng(1280, 800), main = (page: Page) => page.getByRole("main"), decision = (page: Page) => page.locator(".decision");

async function open(page: Page, report: RunExport | null, handlers: Handlers = {}, part = "") {
  const data = { report }, seen = watch(page), runId = report?.run.runId ?? "run_full";
  const api = await mockApi(page, {
    getProject: () => ok(project()), getPersonaSet: () => ok(personas({ status: "confirmed" })), getTaskSpec: () => ok(tasks({ status: "confirmed" })), listRuns: () => ok({ items: RUNS }),
    getReport: () => (data.report ? ok(data.report) : contractError("not_found")), getEvidenceImage: () => ({ status: 200, png: PNG }), ...handlers,
  });
  await page.goto(`/projects/prj_demo/report/${runId}${part}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(main(page).locator(".loading")).toHaveCount(0);
  return { data, api, seen, done: () => { expect(api.problems).toEqual([]); expect(seen).toMatchObject({ problems: [], external: [] }); } };
}

test("完整報告：看證據、匯出與準備修改；沒有指定時顯示最近一輪", async ({ page }) => {
  const s = await open(page, cases.example("run_full"));
  await expect(page).toHaveTitle("測試報告｜ProdVigator");
  await expect(main(page)).toContainText("問題清單（2）");
  await expect(decision(page).getByRole("link", { name: "準備修改介面" })).toHaveAttribute("href", "/projects/prj_demo/change/run_full");
  await checkLayout(page, "report-full");
  for (const tab of ["點擊圖", "Agent 點擊密度", "測試設定"]) { await page.getByRole("button", { name: tab, exact: true }).click(); await checkLayout(page, `report-tab-${tab}`); }
  await page.getByRole("button", { name: "摘要" }).click();
  await page.getByRole("button", { name: /^看證據/ }).first().click();
  await expect.poll(() => page.getByRole("img", { name: /操作前的畫面/ }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1280);
  await checkLayout(page, "report-issue");
  s.data.report = cases.example("run_revised");
  await page.goto("/projects/prj_demo/report");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("修改版第 1 版");
  expect(s.api.calls.filter((c) => c.id === "getReport").at(-1)!.url).toContain("run_revised");
  await checkLayout(page, "report-revision");
  s.done();
});

test("分析中：內容可看，完成後自動出現問題清單；斷線時保留內容", async ({ page }) => {
  let offline = false, current: RunExport = cases.analyzing();
  const s = await open(page, current, { getReport: () => (offline ? "offline" : ok(current)) });
  await expect(main(page)).toContainText("正在整理問題與建議");
  await expect(decision(page)).toHaveCount(0);
  await checkLayout(page, "report-analyzing");
  offline = true;
  await expect(page.getByRole("alert")).toContainText("以下是最後讀到的");
  await expect(main(page)).toContainText("每位人設的結果");
  offline = false;
  current = cases.example("run_full");
  await expect(main(page)).toContainText("問題清單（2）");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(s.api.count("analyzeRun")).toBe(0);
});

test("分析失敗：可以重新分析；沒有金鑰時帶到設定", async ({ page }) => {
  let key = false;
  const s = await open(page, cases.analysisFailed(), { analyzeRun: () => { if (!key) return contractError("api_key_missing"); s.data.report = cases.analyzing(); return ok(s.data.report!.analysis, 202); } });
  await expect(main(page)).toContainText("問題分析沒有完成");
  await checkLayout(page, "report-analysis-failed");
  await decision(page).getByRole("button", { name: "重新分析" }).click();
  await expect(page.getByRole("alert")).toContainText("尚未設定 Claude API 金鑰");
  await expect(page.getByRole("alert").getByRole("link", { name: "前往設定" })).toBeVisible();
  await checkLayout(page, "report-analyze-nokey");
  key = true;
  await decision(page).getByRole("button", { name: "重新分析" }).click();
  await expect(main(page)).toContainText("正在整理問題與建議");
  s.done();
});

test("部分報告：開始分析前先說明費用，取消不會送出", async ({ page }) => {
  const s = await open(page, cases.example("run_stopped"), { analyzeRun: () => { s.data.report = cases.partialAnalyzed(); return ok({ ...cases.analyzing().analysis, runId: "run_stopped" }, 202); } });
  await expect(main(page)).toContainText("你在途中停止了這一輪");
  await checkLayout(page, "report-partial");
  const start = decision(page).getByRole("button", { name: "開始分析" });
  await start.click();
  await expect(page.getByRole("dialog")).toContainText("費用由你的 Claude 帳號支付");
  await checkLayout(page, "report-partial-confirm");
  await page.keyboard.press("Escape");
  await expect(start).toBeFocused();
  expect(s.api.count("analyzeRun")).toBe(0);
  await start.click();
  await page.getByRole("dialog").getByRole("button", { name: "開始分析" }).click();
  await expect(main(page)).toContainText("只依已完成的部分分析");
  await checkLayout(page, "report-partial-analyzed");
  expect(s.api.count("analyzeRun")).toBe(1);
  s.done();
});

test("開始分析時斷線：不說沒有開始，請使用者先重新讀取", async ({ page }) => {
  await open(page, cases.analysisFailed(), { analyzeRun: () => "offline" });
  await decision(page).getByRole("button", { name: "重新分析" }).click();
  await expect(page.getByRole("alert")).toContainText("不確定是否已開始分析");
  await page.getByRole("button", { name: "重新讀取" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const [name, data, text] of [["沒有問題", cases.noIssues, "沒有問題可引用時"], ["沒有可分析的紀錄", cases.nothingRun, "沒有可以分析的紀錄"], ["整輪中止", cases.aborted, "直接匯出"]] as const)
  test(`報告下一步：${name}`, async ({ page }) => {
    const s = await open(page, data());
    await expect(decision(page)).toContainText(text);
    await expect(page.getByRole("link", { name: "準備修改介面" })).toHaveCount(0);
    await checkLayout(page, `report-${name}`);
    s.done();
  });

test("找不到、屬於別的專案、還沒結束、讀取失敗", async ({ page }) => {
  let reply = () => contractError("not_found") as ReturnType<typeof ok>;
  await open(page, null, { getReport: () => reply() });
  await expect(main(page)).toContainText("找不到這一輪的報告");
  await checkLayout(page, "report-missing");
  const other = cases.example("run_full");
  other.run.projectId = other.run.snapshot.project.projectId = "prj_other";
  for (const [next, text] of [[() => ok(other), "找不到這一輪的報告"], [() => contractError("run_not_finished"), "這一輪還沒結束"], [() => contractError("internal_error"), "讀不到這份報告"]] as const) {
    reply = next as typeof reply;
    await page.reload();
    await expect(main(page)).toContainText(text);
  }
  await expect(page.getByRole("button", { name: "再試一次" })).toBeVisible();
});

test("匯出：下載 ZIP 與 JSON，說明要先解壓縮", async ({ page }) => {
  let release = () => {};
  const s = await open(page, cases.example("run_full"), { exportRunZip: async () => { await new Promise<void>((r) => { release = r; }); return { status: 200, file: "zip" }; }, exportRunJson: () => ok(cases.example("run_full")) }, "/export");
  await expect(main(page)).toContainText("先解壓縮，再開啟資料夾裡的 report.html");
  await checkLayout(page, "export");
  const file = page.waitForEvent("download");
  await page.getByRole("button", { name: "下載 ZIP" }).click();
  await expect(page.getByRole("status").filter({ hasText: "正在檢查並打包" })).toBeVisible();
  await checkLayout(page, "export-working");
  release();
  expect((await file).suggestedFilename()).toBe("run_full.zip");
  const json = page.waitForEvent("download");
  await page.getByRole("button", { name: "下載 JSON" }).click();
  expect((await json).suggestedFilename()).toBe("run_full.json");
  await expect(main(page)).toContainText("JSON 已交給瀏覽器下載");
  s.done();
});

test("匯出失敗：列出後端說明的每個原因；部分報告先提醒", async ({ page }) => {
  const details = [{ path: "", message: "測試帳號「一般讀者」無法解密，不能確認報告裡沒有它。請到設定移除這個帳號，再匯出一次。" }, ...Array.from({ length: 9 }, (_, i) => ({ path: "", message: `第 ${i + 1} 張圖片不存在。` }))];
  let reply: () => ReturnType<typeof ok> | "offline" = () => contractError("export_failed", { details });
  const s = await open(page, cases.example("run_stopped"), { exportRunZip: () => reply() }, "/export");
  await expect(main(page)).toContainText("這是部分報告");
  await page.getByRole("button", { name: "下載 ZIP" }).click();
  await expect(page.getByRole("alert")).toContainText("無法解密");
  await expect(page.getByRole("alert")).toContainText("另外還有 2 項");
  await checkLayout(page, "export-failed");
  reply = () => "offline";
  await page.getByRole("button", { name: "下載 ZIP" }).click();
  await expect(page.getByRole("alert")).toContainText("沒有下載檔案");
  expect(s.api.problems).toEqual([]);
});
