// 修改介面每個狀態：攔截 API、三種寬度檢查版面、鍵盤操作。真前後端流程在 change-flow.spec.ts。
import { expect, test, type Page } from "@playwright/test";
import * as data from "../fixtures/web/change-data.ts";
import { contractError, SETTINGS } from "../fixtures/web/contract.ts";
import { mockApi, ok, type Handlers } from "../fixtures/web/mock-api.ts";
import { samplePng } from "../fixtures/web/png.ts";
import { personas, project, RUNS, tasks } from "../fixtures/web/prep-data.ts";
import * as cases from "../unit/report/fixtures.ts";
import { checkLayout, watch } from "./helpers.ts";

test.use({ actionTimeout: 10_000 });
test.describe.configure({ mode: "parallel" });
const PNG = samplePng(1280, 800), CHANGE = "/projects/prj_demo/change/run_full";
const main = (page: Page) => page.getByRole("main"), decision = (page: Page) => page.locator(".decision"), h1 = (page: Page) => page.getByRole("heading", { level: 1 });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }), link = (page: Page, name: string) => page.getByRole("link", { name, exact: true });

async function open(page: Page, path: string, handlers: Handlers = {}) {
  const seen = watch(page), api = await mockApi(page, {
    getProject: () => ok(project()), getPersonaSet: () => ok(personas({ status: "confirmed" })), getTaskSpec: () => ok(tasks({ status: "confirmed" })), listRuns: () => ok({ items: RUNS }), getSettings: () => ok(SETTINGS.saved),
    getReport: () => ok(cases.example("run_full")), listChanges: () => ok({ items: [] }), getSource: () => ok(data.source()), getPlan: () => ok(data.plan()), getRevision: () => ok(data.revision()),
    getRevisionCapture: () => ({ status: 200, png: PNG }), ...handlers,
  });
  await page.goto(path);
  await expect(h1(page)).toBeVisible();
  await expect(main(page).locator(".loading")).toHaveCount(0);
  return { api, seen, done: () => { expect(api.problems).toEqual([]); expect(seen).toMatchObject({ problems: [], external: [] }); } };
}
async function fillSource(page: Page) {
  await page.getByLabel(/^位置/).fill("D:\\示例\\library-site");
  await page.getByRole("radio", { name: /^同一版/ }).check();
  await page.getByLabel(/^補充說明/).fill("與受測網站相同。");
}

// ---- 來源 ----

test("來源：填完才能送出；選入口頁面後產生計畫，完成後停在草稿", async ({ page }) => {
  let release = () => {}, first = true;
  const s = await open(page, CHANGE, {
    listChanges: () => ok(data.history()),
    registerSource: () => { if (first) { first = false; return contractError("entry_html_required", { entryCandidates: ["index.html", "mobile/index.html"] }); } return ok(data.source(), 201); },
    createPlan: async () => { await new Promise<void>((r) => { release = r; }); return ok(data.plan(), 201); },
  });
  await expect(button(page, "產生修改計畫")).toBeDisabled();
  await expect(decision(page)).toContainText("請先填寫原始碼位置");
  await checkLayout(page, "source-form");
  await fillSource(page);
  await button(page, "產生修改計畫").click();
  await expect(decision(page)).toContainText("先選入口頁面");
  await expect(page.getByLabel(/^位置/)).toHaveValue("D:\\示例\\library-site");
  await expect(button(page, "產生修改計畫")).toBeDisabled();
  await checkLayout(page, "source-entry");
  await page.getByLabel(/^入口頁面/).selectOption("mobile/index.html");
  await button(page, "產生修改計畫").click();
  await expect(main(page)).toContainText("目前沒有修改任何檔案");
  await checkLayout(page, "plan-loading");
  // 換頁再回來，進行中的狀態還在，不會重送。
  await link(page, "測試報告").click();
  await link(page, "修改介面").click();
  await expect(main(page)).toContainText("正在提出修改計畫");
  release();
  await expect(h1(page)).toContainText("草稿・第 1 版");
  await expect(page).toHaveURL(/\/change\/run_full\/pln_demo$/);
  expect(s.api.calls.filter((c) => c.id === "registerSource").map((c) => (c.body as { entryHtml: string }).entryHtml)).toEqual([null, "mobile/index.html"]);
  expect([s.api.count("createPlan"), s.api.count("confirmPlan"), s.api.count("createRevision")]).toEqual([1, 0, 0]);
  s.done();
});

test("來源不支援、位置有誤：說明原因並保留填寫內容", async ({ page }) => {
  let reply = () => ok(data.source({ support: { status: "unsupported", reasons: ["framework_source", "too_large"] } }), 201);
  const s = await open(page, CHANGE, { registerSource: () => reply() });
  await fillSource(page);
  await button(page, "產生修改計畫").click();
  await expect(page.getByRole("alert")).toContainText("需要先轉換才能執行的框架檔案");
  await expect(link(page, "匯出報告")).toBeVisible();
  await checkLayout(page, "source-unsupported");
  await button(page, "換一份").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByLabel(/^位置/).fill("D:\\不存在");
  reply = () => contractError("validation_failed", { details: [{ path: "/path", message: "找不到這個位置。" }] }) as ReturnType<typeof ok>;
  await button(page, "產生修改計畫").click();
  await expect(page.getByLabel(/^位置/)).toHaveAttribute("aria-invalid", "true");
  await expect(main(page)).toContainText("找不到這個位置。");
  await checkLayout(page, "source-invalid");
  expect(s.api.count("createPlan")).toBe(0);
  s.done();
});

for (const [code, text] of [["model_unavailable", "目前連不上 Claude"], ["source_changed", "檔案在讀取後改過了"], ["api_key_rejected", "前往設定"]] as const)
  test(`產生計畫失敗：${code}`, async ({ page }) => {
    const s = await open(page, CHANGE, { registerSource: () => ok(data.source(), 201), createPlan: () => contractError(code) });
    await fillSource(page);
    await button(page, "產生修改計畫").click();
    await expect(page.getByRole("alert")).toContainText(text);
    await expect(page.getByLabel(/^補充說明/)).toHaveValue("與受測網站相同。");
    await expect(button(page, "產生修改計畫")).toBeEnabled();
    await checkLayout(page, `plan-error-${code}`);
    s.done();
  });

test("產生計畫時斷線：不說沒有產生，重新讀取後列出已完成的計畫", async ({ page }) => {
  const items = data.history().items.slice(1).map((i) => ({ ...i, planStatus: "draft" as const, revisions: [] })); let made = false;
  await open(page, CHANGE, { registerSource: () => ok(data.source(), 201), createPlan: () => { made = true; return "offline"; }, listChanges: () => ok(data.history(made ? items : [])) });
  await fillSource(page);
  await button(page, "產生修改計畫").click();
  await expect(page.getByRole("alert")).toContainText("不確定是否已產生計畫");
  await button(page, "重新讀取").click();
  await expect(link(page, "看計畫")).toHaveAttribute("href", `${CHANGE}/pln_demo`);
});

test("沒有可改的問題、還沒分析、沒有金鑰、找不到", async ({ page }) => {
  let report = cases.noIssues(), settings = SETTINGS.saved;
  await open(page, CHANGE, { getReport: () => ok(report), getSettings: () => ok(settings), getPlan: () => contractError("not_found"), getRevision: () => contractError("not_found") });
  await expect(main(page)).toContainText("沒有可以修改的問題");
  await expect(button(page, "產生修改計畫")).toHaveCount(0);
  await checkLayout(page, "change-noissue");
  report = cases.analysisFailed();
  await page.reload();
  await expect(main(page)).toContainText("這份報告還沒有分析結果");
  report = cases.example("run_full"); settings = SETTINGS.none;
  await page.reload();
  await expect(main(page)).toContainText("還沒連接 Claude 帳號");
  await fillSource(page);
  await expect(button(page, "產生修改計畫")).toBeDisabled();
  await checkLayout(page, "source-nokey");
  for (const part of ["pln_none", "rev_none"]) { await page.goto(`${CHANGE}/${part}`); await expect(main(page)).toContainText("找不到這筆資料"); }
});

// ---- 計畫 ----

test("計畫：用鍵盤改勾選後先存檔再確認，最後才開始修改", async ({ page }) => {
  const saved = data.plan({ items: data.ITEMS.map((i) => ({ ...i, included: true })) }, "d");
  const s = await open(page, `${CHANGE}/pln_demo`, { getSource: () => ok(data.source({ correspondence: { relation: "unknown", note: "可能是上個月的備份。" } })), savePlan: () => ok(saved), confirmPlan: () => ok(data.plan({ ...saved.changePlan, status: "confirmed", confirmation: { confirmedAt: "2026-12-24T04:01:40Z", contentSha256: "d".repeat(64) } }, "d")), createRevision: () => ok(data.working("applying"), 202), getRevision: () => ok(data.working("applying")) });
  await expect(decision(page)).toContainText("照勾選的 1 項修改？");
  await expect(main(page)).toContainText("原始碼可能與測試時不同");
  await expect(main(page)).toContainText("你的原始檔保持不變");
  await checkLayout(page, "plan-draft");
  const boxes = page.getByRole("checkbox");
  await boxes.first().focus();
  await page.keyboard.press("Space");
  await expect(decision(page)).toContainText("至少選一項");
  await expect(button(page, "確認並修改副本")).toBeDisabled();
  await checkLayout(page, "plan-none");
  await page.keyboard.press("Space");
  await boxes.nth(1).focus();
  await page.keyboard.press("Space");
  await expect(decision(page)).toContainText("照勾選的 2 項修改？");
  expect(s.api.calls.some((c) => ["savePlan", "confirmPlan", "createRevision"].includes(c.id))).toBe(false);
  await button(page, "確認並修改副本").focus();
  await page.keyboard.press("Enter");
  await expect(h1(page)).toContainText("正在修改副本");
  expect(s.api.calls.filter((c) => ["savePlan", "confirmPlan", "createRevision"].includes(c.id)).map((c) => c.body)).toEqual([{ baseVersion: 1, includedPlanItemIds: ["pit_01", "pit_02"] }, { version: 1, contentSha256: "d".repeat(64) }, null]);
  s.done();
});

test("計畫版本衝突：不覆蓋，載入最新內容後才能再確認", async ({ page }) => {
  let view = data.plan();
  const s = await open(page, `${CHANGE}/pln_demo`, { getPlan: () => ok(view) });
  await page.getByRole("checkbox").nth(1).check();
  view = data.plan({ items: data.ITEMS.map((i, n) => ({ ...i, included: n === 1 })) }, "e");
  await button(page, "確認並修改副本").click();
  await expect(page.getByRole("alert")).toContainText("這份計畫在其他地方改過了");
  expect([s.api.count("savePlan"), s.api.count("confirmPlan")]).toEqual([0, 0]);
  await checkLayout(page, "plan-conflict");
  await button(page, "載入最新內容").click();
  await expect(page.getByRole("checkbox").first()).not.toBeChecked();
  await expect(page.getByRole("checkbox").nth(1)).toBeChecked();
  await expect(button(page, "確認並修改副本")).toBeEnabled();
  s.done();
});

test("計畫失效：確認時才發現也會改成唯讀，只能重新產生", async ({ page }) => {
  let view = data.plan();
  const s = await open(page, `${CHANGE}/pln_demo`, { getPlan: () => ok(view), confirmPlan: () => { view = data.plan({ status: "stale", confirmation: null }, "f"); return contractError("source_changed"); } });
  await button(page, "確認並修改副本").click();
  await expect(h1(page)).toContainText("已失效");
  await expect(page.getByRole("checkbox").first()).toBeDisabled();
  await expect(link(page, "重新讀取原始碼")).toHaveAttribute("href", CHANGE);
  await expect(button(page, "確認並修改副本")).toHaveCount(0);
  await checkLayout(page, "plan-stale");
  s.done();
});

test("計畫已確認但不能開始修改；空計畫；再次修改的計畫", async ({ page }) => {
  let view = data.plan();
  await open(page, `${CHANGE}/pln_demo`, { getPlan: () => ok(view), confirmPlan: () => { view = data.plan({ status: "confirmed" }); return ok(view); }, createRevision: () => contractError("preview_busy") });
  await button(page, "確認並修改副本").click();
  await expect(page.getByRole("alert")).toContainText("計畫已確認，但還沒有開始修改");
  await expect(h1(page)).toContainText("已確認");
  await checkLayout(page, "plan-busy");
  view = data.plan({ items: [], notPlanned: [{ issueId: "iss_01", reason: "原始碼裡找不到對應的內容。" }] });
  await page.reload();
  await expect(main(page)).toContainText("這次沒有可以修改的項目");
  await expect(main(page)).toContainText("原始碼裡找不到對應的內容");
  await checkLayout(page, "plan-empty");
  view = data.againPlan();
  await page.reload();
  await expect(main(page)).toContainText("以修改版第 1 版為基礎");
  await expect(main(page)).toContainText("希望按下「預約」的當下看得出有反應。");
  await expect(main(page)).toContainText("修改版第 1 版已經處理。");
  await checkLayout(page, "plan-again");
});

// ---- 修改結果 ----

test("進度三步驟；斷線保留內容；完成後停在對照頁，不自動做任何事", async ({ page }) => {
  let reply: () => ReturnType<typeof ok> | "offline" = () => ok(data.working("applying"));
  const s = await open(page, `${CHANGE}/rev_demo`, { getRevision: () => reply() });
  await expect(main(page).locator(".rows li").first()).toContainText("進行中");
  reply = () => ok(data.working("capturing"));
  await expect(main(page).locator(".rows li").nth(2)).toContainText("進行中");
  await checkLayout(page, "revision-working");
  reply = () => "offline";
  await expect(page.getByRole("alert")).toContainText("以下是最後讀到的");
  reply = () => ok(data.revision());
  await expect(h1(page)).toContainText("修改完成");
  await page.waitForTimeout(2500); // 比查詢間隔長：確認沒有自動換頁或送出
  await expect(page).toHaveURL(/rev_demo$/);
  expect(s.api.calls.filter((c) => !c.id.startsWith("get") && !c.id.startsWith("list"))).toEqual([]);
});

const failedShot = (reason: "load_failed" | "capture_timeout" | "left_preview" | "browser_error") => ({ status: "failed" as const, reason });
test("對照：相同與沒拍到都說明；沒拍到不放替代圖；下一步由使用者選", async ({ page }) => {
  const [first, second] = data.revision().pageComparisons as [any, any];
  const s = await open(page, `${CHANGE}/rev_demo`, { getRevision: () => ok(data.revision({ omittedPages: ["about.html"], pageComparisons: [{ ...first, visualChange: "changed" }, second, { ...second, comparisonId: "cmp_demo-3", pagePath: "left.html", visualChange: "not_comparable", after: failedShot("left_preview"), previewLimits: ["site_link"] }, { ...second, comparisonId: "cmp_demo-4", pagePath: "slow.html", visualChange: "not_comparable", before: failedShot("capture_timeout"), after: failedShot("load_failed") }] })) });
  await expect(main(page)).toContainText("你的原始檔沒有改變");
  await expect(main(page)).toContainText("畫面有改變");
  await expect(main(page)).toContainText("效果可能要操作後才看得到");
  const left = page.getByRole("region", { name: "left.html" });
  await expect(left).toContainText("頁面自動離開預覽");
  await expect(left.getByRole("img", { name: /修改/ })).toHaveCount(1);
  await expect(left).toContainText("頁面有寫死的正式網址");
  const slow = page.getByRole("region", { name: "slow.html" });
  await expect(slow).toContainText("等太久");
  await expect(slow).toContainText("頁面打不開");
  await expect(slow.locator("img")).toHaveCount(0);
  await expect(main(page)).toContainText("另外 1 頁沒有拍");
  await expect(main(page)).toContainText("還沒驗證");
  await expect(page.locator(".side .btn.primary")).toHaveText(["到此結束"]);
  await expect(link(page, "用修改版重新測試")).toHaveAttribute("href", `${CHANGE}/rev_demo/test`);
  await expect(link(page, "再次修改")).toHaveAttribute("href", `${CHANGE}/rev_demo/again`);
  await checkLayout(page, "revision-ready");
  for (const name of ["left.html", "slow.html"]) { await page.getByRole("region", { name }).scrollIntoViewIfNeeded(); await checkLayout(page, `revision-nocapture-${name}`); }
  await button(page, "檔案差異").click();
  await expect(page.getByRole("region", { name: "app.js 的差異" })).toContainText("− 刪除");
  await expect(page.getByRole("region", { name: "app.js 的差異" })).toContainText("＋ 新增");
  await checkLayout(page, "revision-diff");
  await link(page, "到此結束").click();
  await expect(h1(page)).toContainText("已完成");
  await expect(main(page)).toContainText("要用修改版重新測試才知道");
  await checkLayout(page, "revision-done");
  expect(s.api.calls.filter((c) => !c.id.startsWith("get") && !c.id.startsWith("list"))).toEqual([]);
  s.done();
});

test("差異中的程式碼只當成文字", async ({ page }) => {
  const [file] = data.revision().files as [any];
  await open(page, `${CHANGE}/rev_demo`, { getRevision: () => ok(data.revision({ files: [{ ...file, unifiedDiff: `--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-x\n+<img src=x onerror="document.title='hit'">${"很長".repeat(300)}\n` }] })) });
  await button(page, "檔案差異").click();
  await expect(page.locator(".diff")).toContainText("<img src=x");
  await expect(page.locator(".diff img")).toHaveCount(0);
  await expect(page).toHaveTitle("修改完成｜ProdVigator");
  await checkLayout(page, "revision-diff-long");
});

test("開啟預覽：新分頁開對的頁面；忙碌與原檔已變時說明", async ({ page, context }) => {
  await context.route("http://127.0.0.1:431*/**", (route) => route.fulfill({ contentType: "text/html", body: "<p>預覽</p>" }));
  let reply = () => ok({ beforeUrl: "http://127.0.0.1:4311/index.html", afterUrl: "http://127.0.0.1:4312/index.html" });
  await open(page, `${CHANGE}/rev_demo`, { openPreview: () => reply() });
  const box = page.getByRole("region", { name: "events/1.html" });
  for (const [side, port] of [["修改前", 4311], ["修改後", 4312]] as const) {
    const popup = context.waitForEvent("page");
    await box.getByRole("button", { name: `開啟${side}` }).click();
    const tab = await popup;
    await tab.waitForURL(`http://127.0.0.1:${port}/events/1.html`);
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await tab.close();
  }
  reply = () => contractError("preview_busy") as ReturnType<typeof ok>;
  await box.getByRole("button", { name: "開啟修改後" }).click();
  await expect(page.getByRole("alert")).toContainText("預覽正在使用中");
  await expect.poll(() => context.pages().length).toBe(1);
  reply = () => ok({ beforeUrl: null, afterUrl: "http://127.0.0.1:4312/index.html" });
  await box.getByRole("button", { name: "開啟修改前" }).click();
  await expect(box.getByRole("button", { name: "開啟修改前" })).toBeDisabled();
  await expect(box).toContainText("無法開啟當時的版本");
  await expect.poll(() => context.pages().length).toBe(1);
  await checkLayout(page, "revision-nobefore");
});

test("下載修改檔：成功與失敗原因", async ({ page }) => {
  let reply: () => ReturnType<typeof ok> | { status: number; file: string } = () => ({ status: 200, file: "zip" });
  const s = await open(page, `${CHANGE}/rev_demo`, { exportRevisionZip: () => reply() });
  const file = page.waitForEvent("download");
  await button(page, "下載修改檔 ZIP").click();
  expect((await file).suggestedFilename()).toBe("revision-1.zip");
  reply = () => contractError("export_failed", { details: [{ path: "", message: "有一張截圖不存在。" }] });
  await button(page, "下載修改檔 ZIP").click();
  await expect(page.getByRole("alert")).toContainText("有一張截圖不存在。");
  await checkLayout(page, "revision-download-failed");
  s.done();
});

for (const [code, message, next] of [["check_failed", "修改後的 app.js 有一處無法讀取。", "重新產生計畫"], ["original_changed", "原始檔在修改途中改變。", "重新產生計畫"], ["app_interrupted", "本工具在修改途中關閉。", "回計畫再試一次"]] as const)
  test(`修改失敗：${code}，不提供預覽與下載`, async ({ page }) => {
    const checks = data.revision().checks.map((c, i) => (i === 0 ? { ...c, status: "failed" as const, message } : i > 2 ? { ...c, status: "skipped" as const, message: "沒有執行。" } : c));
    const s = await open(page, `${CHANGE}/rev_demo`, { getRevision: () => ok(data.failed(code, message, code === "check_failed" ? { checks } : { checks: [], files: [], originalManifestSha256After: code === "original_changed" ? "9".repeat(64) : null })) });
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(link(page, next)).toBeVisible();
    await expect(page.getByRole("button", { name: /預覽|開啟修改|下載/ })).toHaveCount(0);
    await checkLayout(page, `revision-failed-${code}`);
    s.done();
  });

// ---- 再次修改與重測 ----

test("再次修改：沒有新報告時必填；從原始檔重新開始時選填", async ({ page }) => {
  const s = await open(page, `${CHANGE}/rev_demo/again`, { createPlan: () => ok(data.againPlan(), 201), getPlan: () => ok(data.againPlan()) });
  await expect(button(page, "產生修改計畫")).toBeDisabled();
  await checkLayout(page, "revise-again");
  await page.getByRole("radio", { name: /^從原始檔重新開始/ }).check();
  await expect(button(page, "產生修改計畫")).toBeEnabled();
  await page.getByRole("radio", { name: /^修改版第 1 版/ }).check();
  await expect(button(page, "產生修改計畫")).toBeDisabled();
  await page.getByLabel(/^說明/).fill("希望看得出有反應。");
  await button(page, "產生修改計畫").click();
  await expect(h1(page)).toContainText("修改計畫");
  expect(s.api.calls.find((c) => c.id === "createPlan")!.body).toEqual({ base: { kind: "revision", revisionId: "rev_demo" }, adjustment: "希望看得出有反應。" });
  s.done();
});

test("測過修改版的報告：只能從那一版再改，說明選填；由它產生的下一版要先重測", async ({ page }) => {
  const report = cases.example("run_revised"), old = cases.example("run_full");
  report.analysis = { ...old.analysis, runId: "run_revised", issues: [{ ...old.analysis.issues[0], affectedAttemptIds: [report.attempts[0].attemptId] }], observations: [] };
  const s = await open(page, "/projects/prj_demo/change/run_revised", { getReport: () => ok(report), createPlan: () => contractError("model_unavailable"), getRevision: () => ok(data.againRevision({ runId: "run_revised" })) });
  await expect(main(page)).toContainText("這份報告測的就是這一版");
  await expect(page.getByRole("radio")).toHaveCount(0);
  await button(page, "產生修改計畫").click();
  await expect(page.getByRole("alert")).toContainText("目前連不上 Claude");
  expect(s.api.calls.find((c) => c.id === "createPlan")!.body).toEqual({ base: { kind: "revision", revisionId: "rev_demo" }, adjustment: null });
  await page.goto("/projects/prj_demo/change/run_revised/rev_again");
  await expect(link(page, "再次修改")).toHaveCount(0);
  await expect(page.locator(".side")).toContainText("請先用它重新測試");
  await page.goto("/projects/prj_demo/change/run_revised/rev_again/again");
  await expect(main(page)).toContainText("目前不能直接再改第 2 版");
  await checkLayout(page, "revise-again-blocked");
});

test("用修改版重測：列出限制，按下才開始；不能測與另一輪執行中", async ({ page }) => {
  let check = data.testCheck(), runs = RUNS, reply = () => contractError("preview_busy") as ReturnType<typeof ok>;
  const s = await open(page, `${CHANGE}/rev_demo/test`, { listChanges: () => ok(data.history()), checkRevisionTest: () => ok(check), listRuns: () => ok({ items: runs }), createRun: () => reply() });
  await expect(page.getByRole("radio", { name: /^修改版第 1 版/ })).toBeChecked(); // 從第 1 版的對照頁進來，不換成最新一版
  await expect(main(page)).toContainText("需要網站裡已有的資料，預覽可能沒有");
  await expect(decision(page)).toContainText("共 18 次");
  await checkLayout(page, "retest-revision");
  expect(s.api.count("createRun")).toBe(0);
  await button(page, "開始測試").click();
  await expect(page.getByRole("alert")).toContainText("沒有開始測試");
  reply = () => ok(data.runView(), 201);
  await button(page, "開始測試").click();
  await expect(page).toHaveURL(/\/projects\/prj_demo\/run\/run_/);
  expect(s.api.calls.findLast((c) => c.id === "createRun")!.body).toEqual({ target: { kind: "revision", revisionId: "rev_demo" }, projectId: "prj_demo", personaSetVersion: 1, taskSpecVersion: 1, limits: null, baseRunId: "run_full" });
  runs = [{ ...RUNS.at(-1)!, runId: "run_now", status: "running", analysisStatus: "not_started", issueCount: null, completeness: null } as never];
  await page.goto(`${CHANGE}/rev_demo/test`);
  await expect(decision(page)).toContainText("先處理執行中的測試");
  runs = RUNS;
  check = data.testCheck({ canStart: false, tasks: check.tasks.map((t, i) => (i === 1 ? { ...t, startUrl: "https://library.example/events/list", startPagePath: null, status: "cannot_run", previewLimits: ["start_page_missing"] } : t)) as never });
  await page.reload();
  await expect(main(page)).toContainText("這個修改版無法照原任務測試");
  await expect(main(page)).toContainText("修改版裡找不到這個任務的起始頁");
  await expect(button(page, "開始測試")).toHaveCount(0);
  await checkLayout(page, "retest-revision-blocked");
  await button(page, "改用其他網址").click();
  await expect(decision(page)).toContainText("先修改網址？");
});

const RETEST = "/projects/prj_demo/report/run_revised/retest";
test("重測：從總覽進入，預設最新修改版；網址不變帶上一輪與目前版本，按下才開始", async ({ page }) => {
  const checked: string[] = [], s = await open(page, "/projects/prj_demo", {
    getReport: () => ok(cases.example("run_revised")), listChanges: () => ok(data.history()), createRun: () => ok(data.runView(), 201), getPersonaSet: () => ok(personas({ status: "confirmed", version: 3 })), getTaskSpec: () => ok(tasks({ status: "confirmed", version: 5, personaSetVersion: 3 })),
    checkRevisionTest: () => { const { url } = s_calls().at(-1)!; checked.push(url.split("/").at(-2)!); return ok(data.testCheck({ revisionId: checked.at(-1)!, revisionNumber: checked.at(-1) === "rev_again" ? 2 : 1 })); },
  });
  function s_calls() { return s.api.calls; }
  await link(page, "準備重新測試").click();
  await expect(page).toHaveURL(RETEST);
  await expect(page.getByRole("radio")).toHaveCount(4);
  await expect(page.getByRole("radio", { name: /^修改版第 2 版/ })).toBeChecked();
  await expect(decision(page)).toContainText("用修改版開始新的一輪？");
  await checkLayout(page, "retest-default");
  await page.getByRole("radio", { name: /^修改版第 2 版/ }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: /^修改版第 1 版/ })).toBeChecked();
  await expect(decision(page)).toContainText("用修改版開始新的一輪？");
  expect(checked).toEqual(["rev_again", "rev_demo"]);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("radio", { name: /^網址不變/ })).toBeChecked();
  await expect(main(page)).toContainText("仍是 https://library.example/");
  await expect(main(page)).toContainText("本工具不會替你上線");
  await expect(main(page)).toContainText("沿用第 3 版・6 位");
  await expect(main(page)).toContainText("沿用第 5 版・3 個");
  await checkLayout(page, "retest");
  expect(s.api.count("createRun")).toBe(0);
  await button(page, "開始測試").click();
  await expect(page).toHaveURL(/\/projects\/prj_demo\/run\/run_/);
  expect(s.api.calls.filter((c) => c.id === "createRun").map((c) => c.body)).toEqual([{ target: { kind: "project_url" }, projectId: "prj_demo", personaSetVersion: 3, taskSpecVersion: 5, limits: null, baseRunId: "run_revised" }]);
});

test("重測改用其他網址：不開始測試，帶回網址頁；返回回到網址不變", async ({ page }) => {
  const s = await open(page, RETEST, { getReport: () => ok(cases.example("run_revised")) });
  // 沒有就緒的修改版時，不顯示修改版選項。
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio", { name: /^網址不變/ })).toBeChecked();
  await expect(main(page)).not.toContainText("修改版第");
  await page.getByRole("radio", { name: /^改用其他網址/ }).check();
  await expect(main(page)).toContainText("需要重新確認兩個步驟");
  await expect(main(page)).toContainText("內容沿用第 1 版，需重新確認");
  await expect(button(page, "開始測試")).toHaveCount(0);
  await checkLayout(page, "retest-newurl");
  await button(page, "返回").click();
  await expect(page.getByRole("radio", { name: /^網址不變/ })).toBeChecked();
  await page.getByRole("radio", { name: /^改用其他網址/ }).check();
  await link(page, "前往修改網址").click();
  await expect(page).toHaveURL("/projects/prj_demo/site");
  expect([s.api.count("createRun"), s.api.count("checkRevisionTest")]).toEqual([0, 0]);
});

test("重測網址不變：還沒確認、另一輪執行中、送出失敗與斷線都有說明", async ({ page }) => {
  const failedOnly = data.history().items.map((i) => ({ ...i, revisions: i.revisions.map((r) => ({ ...r, status: "failed" as const })) }));
  let spec = tasks({ status: "draft" }), runs = RUNS, changes: ReturnType<typeof ok> = ok(data.history(failedOnly)), reply: () => ReturnType<typeof ok> | "offline" = () => contractError("version_conflict");
  await open(page, RETEST, { getReport: () => ok(cases.example("run_revised")), getTaskSpec: () => ok(spec), listRuns: () => ok({ items: runs }), listChanges: () => changes, createRun: () => reply() });
  await expect(page.getByRole("radio")).toHaveCount(2); // 失敗的修改版不能測
  await expect(link(page, "前往確認任務")).toHaveAttribute("href", "/projects/prj_demo/tasks");
  await expect(button(page, "開始測試")).toHaveCount(0);
  await checkLayout(page, "retest-unconfirmed");
  spec = tasks({ status: "confirmed" });
  await page.reload();
  await button(page, "開始測試").click();
  await expect(page.getByRole("alert")).toContainText("內容已有較新版本");
  await checkLayout(page, "retest-conflict");
  await button(page, "重新讀取").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  reply = () => contractError("api_key_missing");
  await button(page, "開始測試").click();
  await expect(main(page)).toContainText("還沒連接 Claude 帳號");
  reply = () => "offline";
  await button(page, "開始測試").click();
  await expect(page.getByRole("alert")).toContainText("不確定是否已開始測試");
  changes = contractError("internal_error") as ReturnType<typeof ok>;
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("讀不到修改版清單");
  await expect(button(page, "開始測試")).toBeEnabled();
  runs = [{ ...RUNS.at(-1)!, runId: "run_now", status: "running", analysisStatus: "not_started", issueCount: null, completeness: null } as never];
  await page.reload();
  await expect(decision(page)).toContainText("先處理執行中的測試");
});

test("總覽的修改紀錄：每個修改版都能打開對照與測過的報告", async ({ page }) => {
  const s = await open(page, "/projects/prj_demo", { listChanges: () => ok(data.history()) });
  const card = page.getByRole("region", { name: "修改紀錄" });
  await expect(card.getByRole("row")).toHaveCount(3);
  await expect(card).toContainText("以修改版第 1 版為基礎");
  await expect(card.getByRole("link", { name: /^看對照.*修改版第 1 版$/ })).toHaveAttribute("href", `${CHANGE}/rev_demo`);
  await expect(card.getByRole("link", { name: "第 1 份報告" })).toHaveAttribute("href", "/projects/prj_demo/report/run_revised");
  await card.scrollIntoViewIfNeeded();
  await checkLayout(page, "overview-changes");
  s.done();
});
