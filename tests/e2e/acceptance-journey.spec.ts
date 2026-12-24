// AC-01 與 F07、F08、F10（離線）：照 README 用 npm start 啟動，環境中沒有 Orca 與金鑰，全程用畫面操作。只有 Claude 是本機假伺服器。
// 驗收乾淨複本時，設定 UXT_ACCEPT_ROOT（產品資料夾）與 UXT_ACCEPT_BROWSERS（那一份安裝的測試瀏覽器）。
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { startDemoSite } from "../../demo-site/server.ts";
import { expected, ISSUE, KEY, leaks, matches, processesUsing, startClaude, startProduct, unzip, violations, type Play } from "../acceptance/world.ts";
import { hashes } from "../integration/revision/product.ts";
import { watch } from "./helpers.ts";

test.use({ actionTimeout: 15_000 });
const { browserTurn }: { browserTurn: (kind: string) => Promise<() => void | Promise<void>> } = await import(new URL("../../scripts/browser-turn.mjs", import.meta.url).href);
const SLOW = 180_000, RUN = 600_000, goal = expected.get("F07")!.tasks[0]!.goal;
const main = (page: Page) => page.getByRole("main"), title = (page: Page) => page.getByRole("heading", { level: 1 });
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true }).click(), follow = (page: Page, name: string) => page.getByRole("link", { name, exact: true }).click();

test("AC-01：沒有 Orca，照 README 啟動，從輸入金鑰一路做到測試、匯出、修改與重測", async ({ page }) => {
  test.setTimeout(1_800_000);
  const release = await browserTurn("preview-ports"), dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, "journey-")), site = await startDemoSite(), plays: Play[] = [{ scenario: "F02", goal, cases: ["blocked"] }], claude = await startClaude({ plays });
  const seen = watch(page);
  let product: Awaited<ReturnType<typeof startProduct>> | null = null;
  try {
    product = await startProduct(dir, claude, { npm: true });
    const p = product;
    expect(p.log()).toContain(`已啟動：http://127.0.0.1:${p.port}`);
    expect(await p.ok("GET", "/settings")).toMatchObject({ apiKeyConfigured: false, apiKeySource: null, browserReady: true });

    // 在畫面輸入金鑰（README 建議的方式）。
    await page.goto(`${p.url}/settings`);
    await page.getByLabel("API 金鑰").fill(KEY);
    await press(page, "驗證並儲存");
    await expect(page).not.toHaveURL(/settings/, { timeout: 60_000 }); // 向 Claude 確認並用 Windows 加密，電腦忙碌時會超過 5 秒

    // AC-02：只填網址與簡介。
    await page.goto(`${p.url}/projects/new`);
    await page.getByRole("textbox", { name: /^網址/ }).fill(`${site.origin}/pickup/index.html`);
    await page.getByRole("textbox", { name: /^簡介/ }).fill("青禾圖書館的預約取書網站，讓居民選書並到分館領取。");
    await press(page, "檢查網址");
    await expect(title(page)).toHaveText("網址檢查結果", { timeout: SLOW });
    await press(page, "產生人設");
    await expect(page.getByRole("article")).toHaveCount(6, { timeout: SLOW });
    await expect(page.getByRole("button", { name: "開始測試" })).toHaveCount(0);
    await press(page, "確認並產生任務");
    await page.getByRole("button", { name: "確認說明書" }).click({ timeout: SLOW });
    await press(page, "開始測試");
    await expect(page).toHaveURL(/\/report\/run_[\w-]+$/, { timeout: RUN });

    // F02／F07 的原版：六位都卡在「下一步」，列為阻斷問題。
    const run = page.url().split("/").at(-1)!, project = new URL(page.url()).pathname.split("/")[2]!, report = await p.ok("GET", `/runs/${run}/report`), order = expected.get("F02")!;
    expect(claude.problems).toEqual([]);
    const stuck = report.attempts.filter((a: any) => a.taskId === report.run.snapshot.taskSpecification.tasks[0].taskId);
    expect(stuck.map((a: any) => matches(order, "blocked", a))).toEqual(Array(6).fill(true));
    expect(report.attempts.filter((a: any) => a.outcome === "completed")).toHaveLength(12);
    expect(report.analysis.issues.map((i: any) => [i.title, i.severity, i.affectedAttemptIds.length])).toEqual([[ISSUE, "blocker", 6]]);
    expect(violations(report)).toEqual([]);
    await expect(main(page).getByRole("article").filter({ hasText: ISSUE })).toContainText("阻斷");

    // F07：來源是示範站的 F02，只改副本。
    const source = join(dir, "pickup-site");
    cpSync(new URL("../../demo-site/scenarios/F02", import.meta.url), source, { recursive: true });
    const original = hashes(source);
    await follow(page, "準備修改介面");
    await page.getByLabel(/^位置/).fill(source);
    await page.getByRole("radio", { name: /^同一版/ }).check();
    await page.getByLabel(/^補充說明/).fill("與受測網站相同。");
    await press(page, "產生修改計畫");
    await expect(title(page)).toContainText("草稿・第 1 版");
    await press(page, "確認並修改副本");
    await expect(title(page)).toContainText("修改完成", { timeout: SLOW });
    const id = /rev_[\w-]+/.exec(page.url())![0], revision = await p.ok("GET", `/revisions/${id}`), copy = hashes(join(p.data, "revisions", id, "copy")), fix = expected.get("F07")!.referenceFix!;
    expect(revision.checks.map((c: any) => c.status)).toEqual(Array(5).fill("passed"));
    expect(revision.pageComparisons.map((c: any) => c.visualChange)).toEqual(revision.pageComparisons.map(() => "same")); // 效果要按下按鈕才看得到
    expect([hashes(source), Object.keys(original).filter((f) => copy[f] !== original[f])]).toEqual([original, [fix.path]]);
    await page.waitForTimeout(3000);
    expect((await p.ok("GET", `/projects/${project}/runs`)).items).toHaveLength(1); // AC-12：沒有自動重測

    // F08：使用者自己按下才重測；同樣的任務這次能完成，而且測的是 4312 的副本。
    const visits = site.requests.length, before = claude.prompts.length;
    plays[0] = { scenario: "F08", goal, cases: ["retest-revised"] }; // 修改版上的操作步驟
    await follow(page, "用修改版重新測試");
    await press(page, "開始測試");
    await expect(page).toHaveURL(/\/report\/run_[\w-]+$/, { timeout: RUN });
    const next = page.url().split("/").at(-1)!, again = await p.ok("GET", `/runs/${next}/report`);
    expect(next).not.toBe(run);
    expect(again.run).toMatchObject({ status: "completed", snapshot: { target: { kind: "revision", revisionId: id } }, comparison: { baseRunId: run, changedSettings: ["test_target"] } });
    expect([again.run.snapshot.personaSet, again.run.snapshot.taskSpecification]).toEqual([report.run.snapshot.personaSet, report.run.snapshot.taskSpecification]);
    expect(again.attempts.map((a: any) => a.outcome)).toEqual(Array(18).fill("completed"));
    const first = again.run.snapshot.taskSpecification.tasks[0].taskId;
    expect(again.attempts.filter((a: any) => a.taskId === first).map((a: any) => matches(expected.get("F08")!, "retest-revised", a))).toEqual(Array(6).fill(true));
    expect(violations(again)).toEqual([]);
    expect(again.evidence.filter((e: any) => !e.url.startsWith("http://127.0.0.1:4312/"))).toEqual([]);
    expect(site.requests).toHaveLength(visits);
    for (const { text } of claude.prompts.slice(before).filter((x) => x.kind === "decision")) for (const hint of [ISSUE, id, "4312", "next-step", "修改版"]) expect(text).not.toContain(hint);
    await expect(main(page)).toContainText("修改版第 1 版");
    await expect(main(page)).toContainText("這一輪測的是本機預覽，不是正式網址");

    // 匯出兩輪，解壓縮到另一個資料夾。
    const folders: string[] = [];
    for (const [i, runId] of [run, next].entries()) {
      await page.goto(`${p.url}/projects/${project}/report/${runId}/export`);
      const download = page.waitForEvent("download");
      await press(page, "下載 ZIP");
      const zip = join(dir, `export-${i}.zip`), folder = join(dir, `另一個資料夾 ${i}`);
      await (await download).saveAs(zip);
      unzip(zip, folder);
      folders.push(folder);
    }
    expect(seen).toMatchObject({ problems: [], external: [] });
    expect(claude.problems).toEqual([]);

    // F10：關閉產品與示範站之後，報告仍可開啟，圖片都在。
    await p.stop();
    await site.close();
    await expect(fetch(p.url)).rejects.toThrow();
    for (const [i, folder] of folders.entries()) {
      const outside: string[] = [], root = pathToFileURL(folder).href, saved = JSON.parse(readFileSync(join(folder, "run.json"), "utf8")), listen = (r: { url(): string }) => { if (!r.url().startsWith(`${root}/`)) outside.push(r.url()); };
      await page.goto("about:blank");
      page.on("request", listen);
      await page.goto(`${root}/report.html`);
      await expect(title(page)).toContainText("測試報告");
      if (i === 1) for (const text of ["修改版第 1 版", "這一輪測的是本機預覽，不是正式網址"]) await expect(page.getByText(text).first()).toBeVisible();
      await page.getByRole("navigation", { name: "報告分頁" }).getByRole("button", { name: "點擊圖", exact: true }).click();
      await expect.poll(() => page.locator("figure.shot img").evaluateAll((all) => all.length > 0 && all.every((img) => (img as HTMLImageElement).naturalWidth === 1280))).toBe(true);
      expect(outside).toEqual([]);
      expect(saved.run.runId).toBe([run, next][i]);
      page.off("request", listen);
    }

    // 金鑰不在資料、匯出、日誌、暫存檔或送給模型的內容裡，也沒有留下程序。
    await expect.poll(() => processesUsing(dir), { timeout: 120_000 }).toEqual([]);
    expect(leaks(dir, [KEY])).toEqual([]);
    expect([p.log(), JSON.stringify(claude.prompts)].filter((x) => x.includes(KEY))).toEqual([]);
  } finally {
    await product?.stop();
    claude.close();
    await site.close().catch(() => {});
    await release();
  }
});
