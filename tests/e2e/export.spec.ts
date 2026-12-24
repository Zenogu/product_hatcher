// 離線報告的完整路徑：從真正的後端下載 ZIP，用 Windows 內建的 tar 解壓縮，關閉後端，再以 file:// 開啟。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { buildApp } from "../../src/server/app.ts";
import { loadConfig } from "../../src/server/config.ts";
import { hostile, seed } from "../integration/export/support.ts";
import * as cases from "../unit/report/fixtures.ts";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** 下載並解壓縮；回傳時後端已關閉。資料夾名稱故意含中文、空格與網址特殊字元。 */
async function download(page: Page, data: any): Promise<{ folder: string; report: any }> {
  const dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, "export-")), port = await freePort(), { runId } = data.run, base = `http://127.0.0.1:${port}`;
  const config = { ...loadConfig({}), port, dataDir: join(dir, "data"), secretsDir: join(dir, "secrets") };
  await seed(config.dataDir, data);
  const app = await buildApp({ config }), folder = join(dir, "下載 的報告 #1 100%");
  try {
    await app.listen({ host: "127.0.0.1", port });
    await page.goto(base);
    const report = await page.evaluate(async (path) => (await fetch(path)).json(), `/api/v1/runs/${runId}/report`);
    const started = page.waitForEvent("download");
    await page.evaluate((path) => { const a = document.createElement("a"); a.href = path; a.download = ""; a.click(); }, `/api/v1/runs/${runId}/export.zip`);
    const file = await started;
    expect(file.suggestedFilename()).toBe(`${runId}.zip`);
    await file.saveAs(join(dir, `${runId}.zip`));
    mkdirSync(folder);
    execFileSync(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xf", join(dir, `${runId}.zip`), "-C", folder]);
    return { folder, report };
  } finally { await app.close(); }
}

/** 以 file:// 開啟，記錄錯誤與所有不在解壓縮資料夾內的請求。 */
async function open(page: Page, folder: string) {
  const problems: string[] = [], outside: string[] = [], root = pathToFileURL(folder).href;
  await page.goto("about:blank");
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("request", (r) => { if (!r.url().startsWith(`${root}/`)) outside.push(r.url()); });
  page.on("websocket", (s) => outside.push(s.url()));
  await page.goto(`${root}/report.html`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("測試報告");
  return { problems, outside };
}
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "報告分頁" }).getByRole("button", { name, exact: true }).click();
/** 設定 UXT_SHOTS 時另存整頁截圖，供人工查看（請放在 repo 外）。 */
async function shoot(page: Page, name: string) {
  if (!process.env.UXT_SHOTS) return;
  mkdirSync(process.env.UXT_SHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.UXT_SHOTS, `export-${name}.png`), fullPage: true, animations: "disabled" });
}
const shownImages = async (page: Page, seen: Set<string>) => {
  await expect.poll(() => page.locator("figure.shot img").evaluateAll((all) => all.every((e) => (e as HTMLImageElement).naturalWidth === 1280 && (e as HTMLImageElement).naturalHeight === 800))).toBe(true);
  await expect(page.getByText("畫面證據無法讀取")).toHaveCount(0);
  for (const id of await page.locator("figure.shot").evaluateAll((all) => all.map((e) => e.getAttribute("data-evidence")!))) seen.add(id);
};

test("完整報告：每一張證據都在畫面上顯示，內容與線上相同，沒有外部請求", async ({ page }) => {
  test.setTimeout(90_000);
  const { folder, report } = await download(page, cases.example("run_full")), { problems, outside } = await open(page, folder);
  const exported = JSON.parse(readFileSync(join(folder, "run.json"), "utf8")), embedded = await page.locator("#report-data").evaluate((e) => JSON.parse(e.textContent!));
  expect(embedded).toEqual(exported);
  expect({ ...exported, exportedAt: null }).toEqual({ ...report, exportedAt: null });
  expect(readdirSync(join(folder, "evidence")).sort()).toEqual(report.evidence.map((e: any) => `${e.evidenceId}.png`).sort());
  await shoot(page, "full-summary");

  const seen = new Set<string>(), cells = page.locator("button.cell");
  for (const name of ["點擊圖", "Agent 點擊密度"]) {
    await tab(page, name);
    for (const screen of await page.getByRole("group", { name: "選擇畫面" }).getByRole("button").all()) { await screen.click(); await shownImages(page, seen); }
    await shoot(page, name === "點擊圖" ? "full-clicks" : "full-density");
  }
  await tab(page, "測試設定");
  await shoot(page, "full-settings");
  await tab(page, "摘要");
  await expect(cells).toHaveCount(report.attempts.length);
  for (let i = 0; i < report.attempts.length; i++) {
    await cells.nth(i).click();
    await shownImages(page, seen);
    for (const step of await page.locator("button.step").all()) for (const side of ["操作前", "操作後"]) {
      await step.click();
      await page.getByRole("button", { name: side, exact: true }).click();
      await shownImages(page, seen);
    }
    if (i === 1) await shoot(page, "full-attempt");
    await page.getByRole("button", { name: "回摘要" }).click();
  }
  await page.getByRole("button", { name: /^看證據/ }).first().click();
  await shownImages(page, seen);
  await shoot(page, "full-issue");
  expect([...seen].sort()).toEqual(report.evidence.map((e: any) => e.evidenceId).sort());
  expect(problems).toEqual([]);
  expect(outside).toEqual([]);
});

for (const [name, file, make, texts] of [
  ["停止且尚未分析", "stopped", () => cases.example("run_stopped"), ["部分報告", "你在途中停止了這一輪", "中斷", "未執行"]],
  ["執行失敗", "aborted", cases.aborted, ["部分報告", "這一輪中途中止"]],
  ["修改版", "revised", () => cases.example("run_revised"), ["修改版第 1 版", "重新測試", "這一輪測的是本機預覽，不是正式網址"]],
] as const) test(`${name}：離線報告有相同的標示`, async ({ page }) => {
  const { folder, report } = await download(page, make()), { problems, outside } = await open(page, folder);
  for (const text of texts) await expect(page.getByText(text).first()).toBeVisible();
  if (report.analysis.status === "not_started") await expect(page.getByText(/尚未.*分析|還沒.*分析/).first()).toBeVisible();
  await shoot(page, file);
  await tab(page, "點擊圖");
  await shownImages(page, new Set());
  expect(problems).toEqual([]);
  expect(outside).toEqual([]);
});

test("資料含惡意 HTML：只顯示成文字，不執行", async ({ page }) => {
  const { folder } = await download(page, hostile()), { problems, outside } = await open(page, folder);
  const safe = async () => expect(await page.evaluate(() => [(window as any).pwned, document.scripts.length, document.querySelectorAll("img[onerror]").length])).toEqual([undefined, 2, 0]);
  await expect(page.getByText("window.pwned=1").first()).toBeVisible();
  for (const name of ["點擊圖", "Agent 點擊密度", "測試設定", "摘要"]) { await tab(page, name); await safe(); }
  await page.getByRole("button", { name: /^看證據/ }).first().click();
  await safe();
  await shoot(page, "hostile");
  expect(problems).toEqual([]);
  expect(outside).toEqual([]);
  // 就算程式被竄改，CSP 也會擋下沒有核准的程式與對外連線。
  expect(await page.evaluate(async () => {
    const script = document.createElement("script");
    script.textContent = "window.pwned = 1";
    document.body.append(script);
    return [(window as any).pwned, await fetch("http://127.0.0.1:9/").then(() => "sent", () => "blocked")];
  })).toEqual([undefined, "blocked"]);
  expect(problems.filter((p) => /Content Security Policy/.test(p)).length).toBeGreaterThanOrEqual(2);
});

test("圖片沒有一起解壓縮時，說明要先解壓縮", async ({ page }) => {
  const { folder } = await download(page, cases.example("run_full"));
  renameSync(join(folder, "evidence"), join(folder, "evidence-moved"));
  await open(page, folder);
  await tab(page, "點擊圖");
  await expect(page.getByText("請先把下載的 ZIP 完整解壓縮，再開啟 report.html。")).toBeVisible();
});
