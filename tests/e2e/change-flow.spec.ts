// 真前後端：報告 → 來源 → 計畫 → 確認 → 前後對照 → 差異 → 匯出。真正的後端與測試瀏覽器；只有 Claude 是本機假伺服器。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { buildApp } from "../../src/server/app.ts";
import { loadConfig } from "../../src/server/config.ts";
import { files, openStorage } from "../../src/server/storage/index.ts";
import { seed } from "../integration/export/support.ts";
import * as cases from "../unit/report/fixtures.ts";
import { hashes, startProduct, writeTree, type Product, type Script } from "../integration/revision/product.ts";
import { checkLayout, watch } from "./helpers.ts";

// 這個檔案的每個測試都會真的開啟 4311、4312；整台電腦同時只能有一個測試使用，等候時間算在 15 分鐘的時限內。
const { browserTurn }: { browserTurn: (kind: string) => Promise<() => void | Promise<void>> } = await import(new URL("../../scripts/browser-turn.mjs", import.meta.url).href);
const LIMIT = 900_000;
let release: (() => void | Promise<void>) | null = null;
test.beforeEach(async () => { test.setTimeout(LIMIT); release = await browserTurn("preview-ports"); });
test.afterEach(async () => { await release?.(); release = null; });

const SITE: Record<string, string> = {
  "index.html": '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>圖書館</title><link rel="stylesheet" href="style.css"></head><body><h1>圖書館</h1><a href="events/1.html">活動</a></body></html>\n',
  "events/1.html": '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>活動</title><link rel="stylesheet" href="../style.css"></head><body><h1>活動</h1><button id="book">預約</button><p id="done"></p><script src="../app.js"></script></body></html>\n',
  "app.js": "document.querySelector('#book').addEventListener('clik', () => { document.querySelector('#done').textContent = '已預約'; });\n",
  "style.css": "body { margin: 40px; }\nbutton { color: #999; }\n",
};
const listen = async (server: Server) => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); return (server.address() as AddressInfo).port; };
const close = (server: Server) => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });

/** 第一次問計畫、第二次問修改內容；修改內容要帶回計畫項目的編號。 */
function fakeClaude(prompts: string[]) {
  return createServer(async (request, response) => {
    let text = "";
    request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
    for await (const chunk of request) text += chunk;
    prompts.push(text);
    const ids = [...new Set([...text.matchAll(/planItemId\\":\\"(pit_[\w-]+)/g)].map((m) => m[1]!))];
    const item = { issueIds: ["iss_01"], purpose: "讓「預約」第一次按下就生效", files: ["app.js"], approach: "改正事件名稱", causeStatus: "confirmed_in_source", expectedEffect: "按下後看得到已預約", tradeoffs: "沒有明顯取捨" };
    const value = prompts.length === 1
      ? { items: [item, { ...item, issueIds: ["iss_02"], purpose: "讓按鈕看起來可以按", files: ["style.css"], approach: "加深文字顏色", expectedEffect: "按鈕文字變深" }], notPlanned: [] }
      : { edits: [{ planItemId: ids[0], path: "app.js", oldText: "'clik'", newText: "'click'" }, { planItemId: ids[1], path: "style.css", oldText: "#999", newText: "#111" }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [{ type: "text", text: JSON.stringify(value) }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
  });
}

test("報告 → 計畫 → 確認 → 對照 → 匯出：原始檔不變，修改版真的可以操作", async ({ page, context }) => {
  test.setTimeout(LIMIT);
  const dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, "change-")), site = join(dir, "library-site"), prompts: string[] = [], claude = fakeClaude(prompts), data = cases.example("run_full"), RUN = data.run.runId;
  for (const [path, text] of Object.entries(SITE)) { mkdirSync(dirname(join(site, path)), { recursive: true }); writeFileSync(join(site, path), text); }
  const before = hashes(site), probe = createServer(), port = await listen(probe);
  await close(probe);
  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "sk-ant-FAKE-CHANGE-E2E";
  const config = { ...loadConfig({}), port, dataDir: join(dir, "data"), secretsDir: join(dir, "secrets"), modelBaseUrl: `http://127.0.0.1:${await listen(claude)}` };
  await seed(config.dataDir, data);
  const storage = await openStorage(config.dataDir);
  await storage.write(files.project(data.run.projectId), data.run.snapshot.project);
  await storage.close();
  const app = await buildApp({ config }), seen = watch(page), button = (name: string) => page.getByRole("button", { name, exact: true });
  try {
    await app.listen({ host: "127.0.0.1", port });
    await page.goto(`http://127.0.0.1:${port}/projects/${data.run.projectId}/report/${RUN}`);
    await page.getByRole("link", { name: "準備修改介面" }).click();
    await page.getByLabel(/^位置/).fill(site);
    await page.getByRole("radio", { name: /^同一版/ }).check();
    await page.getByLabel(/^補充說明/).fill("與受測網站相同。");
    await button("產生修改計畫").click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("草稿・第 1 版");
    await expect(page.locator(".decision")).toContainText("照勾選的 2 項修改？");
    await checkLayout(page, "flow-plan");
    expect(prompts).toHaveLength(1);
    await button("確認並修改副本").click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("修改完成", { timeout: 240_000 });
    expect(prompts).toHaveLength(2);
    await expect(page.getByRole("main")).toContainText("你的原始檔沒有改變");
    const shots = page.locator(".capture img");
    await expect.poll(() => shots.evaluateAll((all) => all.length > 0 && all.every((img) => (img as HTMLImageElement).naturalWidth === 1280))).toBe(true);
    await checkLayout(page, "flow-compare");

    // 修改後的版本真的可以按；修改前的版本仍然沒有反應。
    const events = page.getByRole("region", { name: "events/1.html" });
    for (const [side, text] of [["修改前", ""], ["修改後", "已預約"]] as const) {
      const popup = context.waitForEvent("page");
      await events.getByRole("button", { name: `開啟${side}` }).click();
      const tab = await popup;
      await tab.getByRole("button", { name: "預約" }).click();
      await expect(tab.locator("#done")).toHaveText(text);
      await tab.close();
    }
    await button("檔案差異").click();
    await expect(page.getByRole("region", { name: "app.js 的差異" })).toContainText("＋ 新增");
    await checkLayout(page, "flow-diff");

    await page.getByRole("link", { name: "到此結束" }).click();
    const zip = page.waitForEvent("download");
    await button("下載修改檔 ZIP").click();
    await (await zip).saveAs(join(dir, "revision.zip"));
    const out = join(dir, "out");
    mkdirSync(out);
    execFileSync(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xf", join(dir, "revision.zip"), "-C", out]);
    const script = readdirSync(out, { recursive: true, withFileTypes: true }).find((f) => f.name === "app.js")!;
    expect(readFileSync(join(script.parentPath, script.name), "utf8")).toBe(SITE["app.js"]!.replace("'clik'", "'click'"));

    await page.getByRole("link", { name: "匯出報告" }).click();
    const report = page.waitForEvent("download");
    await button("下載 ZIP").click();
    expect((await report).suggestedFilename()).toBe(`${RUN}.zip`);
    // 總覽找得到這個修改版；全程沒有自動重測，原始檔一個位元組都沒變。
    await page.getByRole("link", { name: "專案總覽" }).click();
    await expect(page.getByRole("region", { name: "修改紀錄" })).toContainText("修改版第 1 版");
    expect(prompts).toHaveLength(2);
    expect(hashes(site)).toEqual(before);
    expect(seen).toMatchObject({ problems: [], external: [] });
  } finally {
    await app.close(); await close(claude);
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = key;
  }
});

// ---- 整體驗收（AC-11、AC-12）：以 main.ts 啟動產品，可以強制關閉再重開 ----
const LIBRARY: Record<string, string> = {
  "index.html": '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>圖書館</title><link rel="stylesheet" href="style.css"></head><body><h1>圖書館</h1><p>星期六 09:00 開門</p><a href="events/1.html">活動</a></body></html>\n',
  "events/1.html": SITE["events/1.html"]!, "app.js": SITE["app.js"]!, "style.css": SITE["style.css"]!, "hours.html": '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>時間</title></head><body><p>九點</p></body></html>\n', "data/books.json": "[]\n",
};
const BOOK = { purpose: "讓「預約」第一次按下就生效", files: ["app.js"], approach: "改正事件名稱" }, COLOR = { purpose: "讓按鈕看起來可以按", files: ["style.css"], approach: "加深文字顏色" };
const FIX_BOOK = { path: "app.js", oldText: "'clik'", newText: "'click'" }, FIX_COLOR = { path: "style.css", oldText: "#999", newText: "#111" };
const SLOW = 180_000, heading = (page: Page) => page.getByRole("heading", { level: 1 }), press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click(), follow = (page: Page, name: string) => page.getByRole("link", { name, exact: true }).click();
const revisionIn = (page: Page) => /rev_[\w-]+/.exec(page.url())![0];

async function world(name: string, script: Script) {
  const dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, `${name}-`)), data = cases.example("run_full"), site = writeTree(join(dir, "library-site"), LIBRARY);
  const product = await startProduct(dir, data, script), at = `${product.url}/projects/${data.run.projectId}`;
  return { product, site, at, run: data.run.runId as string, project: data.run.projectId as string };
}
async function provideSource(page: Page, site: string) {
  await page.getByLabel(/^位置/).fill(site);
  await page.getByRole("radio", { name: /^同一版/ }).check();
  await page.getByLabel(/^補充說明/).fill("與受測網站相同。");
  await press(page, "產生修改計畫");
  await expect(heading(page)).toContainText("草稿・第 1 版");
}
/** 沒有任何程式路徑會自己開始測試或修改：停留、重新整理之後，頁面、紀錄與 Claude 的次數都相同。 */
async function staysPut(page: Page, product: Product) {
  const before = { url: page.url(), count: { ...product.claude.count }, runs: product.runIds(), revisions: product.revisionIds() };
  await page.waitForTimeout(2500); // 比畫面查詢進度的間隔長
  await page.reload();
  await expect(heading(page)).toBeVisible();
  await page.waitForTimeout(500);
  expect({ url: page.url(), count: product.claude.count, runs: product.runIds(), revisions: product.revisionIds() }).toEqual(before);
}

test("完整流程：計畫 → 確認 → 只改副本 → 對照 → 手動重測 → 新報告標明測的是修改版", async ({ page }) => {
  test.setTimeout(LIMIT);
  const { product, site, at, run, project } = await world("accept", { plans: [[BOOK, COLOR]], edits: [[FIX_BOOK, FIX_COLOR]] }), { claude } = product, original = hashes(site), seen = watch(page);
  try {
    await page.goto(`${at}/report/${run}`);
    await follow(page, "準備修改介面");
    await provideSource(page, site);

    // 只有計畫、還沒確認：放著、重新整理或選「先不要」都不會改任何檔案。
    await staysPut(page, product);
    await press(page, "先不要");
    await expect(page).toHaveURL(`${at}/report/${run}`);
    expect([product.revisionIds(), claude.count.edits, hashes(site)]).toEqual([[], 0, original]);
    await follow(page, "準備修改介面");
    await follow(page, "看計畫");

    await press(page, "確認並修改副本");
    await expect(heading(page)).toContainText("修改完成", { timeout: SLOW });
    const id = revisionIn(page), revision = await product.get(`/revisions/${id}`);
    expect(revision.checks.map((c: any) => c.status)).toEqual(Array(5).fill("passed"));
    expect(hashes(site)).toEqual(original);
    const copy = hashes(product.copy(id)), changed = Object.keys(original).filter((path) => copy[path] !== original[path]);
    expect([Object.keys(copy), changed]).toEqual([Object.keys(original), ["app.js", "style.css"]]);
    await expect.poll(() => page.locator(".capture img").evaluateAll((all) => all.map((img) => (img as HTMLImageElement).naturalWidth))).toEqual([1280, 1280, 1280, 1280]);
    await staysPut(page, product); // 改完停在對照頁，不自動重測、不自動跳頁
    expect(product.runIds()).toEqual([run]);

    // 使用者自己按下才重測；測的是 4312 的副本。
    await follow(page, "用修改版重新測試");
    await expect(page.getByRole("radio", { name: /^修改版第 1 版/ })).toBeChecked();
    await expect(page.getByRole("radio")).toHaveCount(3); // 修改版、網址不變、改用其他網址
    await expect(page.getByRole("main")).toContainText("不能自行指定網址");
    await expect(page.getByRole("main")).toContainText("仍會從那裡讀取"); // 寫死正式網址的檔案不會被擋（0003 實測），畫面不可說完全不連
    expect(product.runIds()).toEqual([run]);
    await checkLayout(page, "accept-retest");
    await press(page, "開始測試");
    await expect(page).toHaveURL(/\/run\/run_[\w-]+$/, { timeout: SLOW });
    const next = page.url().split("/").at(-1)!;
    await expect.poll(async () => (await product.get(`/runs/${next}`)).run.analysisStatus, { timeout: 420_000, intervals: [1000] }).toBe("completed");
    const report = await product.get(`/runs/${next}/report`);
    expect(report.run).toMatchObject({ status: "completed", snapshot: { target: { kind: "revision", revisionId: id, revisionNumber: 1, previewOrigin: "http://127.0.0.1:4312" } }, comparison: { baseRunId: run } });
    expect(report.run.comparison.changedSettings).toContain("test_target");
    expect(report.run.snapshot.personaSet.personas).toEqual((await product.get(`/runs/${run}/report`)).run.snapshot.personaSet.personas);
    expect(report.attempts.map((a: any) => a.outcome)).toEqual(Array(18).fill("completed"));
    expect(report.evidence.filter((e: any) => !e.url.startsWith("http://127.0.0.1:4312/"))).toEqual([]);
    expect(report.evidence.some((e: any) => e.visibleText.includes("已預約"))).toBe(true); // 修好的按鈕在重測時真的有反應
    // 測試模型不知道上一輪的問題與改了什麼。
    for (const { text } of claude.prompts.filter((p) => p.kind === "decision")) for (const secret of [BOOK.purpose, COLOR.purpose, "clik"]) expect(text).not.toContain(secret);

    await page.goto(`${at}/report/${next}`);
    await expect(page.getByRole("main")).toContainText("修改版第 1 版");
    await expect(page.getByRole("main")).toContainText("這一輪測的是本機預覽，不是正式網址");
    await checkLayout(page, "accept-report");
    await page.goto(at);
    await expect(page.getByRole("region", { name: "修改紀錄" })).toContainText("第 1 份報告");
    expect((await product.get(`/projects/${project}/changes`)).items[0].revisions[0].testRunIds).toEqual([next]);
    expect([hashes(site), hashes(product.copy(id))]).toEqual([original, copy]);
    expect(claude.count).toMatchObject({ plan: 1, edits: 1, analysis: 1 });
    expect(claude.problems).toEqual([]);
    expect(seen).toMatchObject({ problems: [], external: [] });
  } finally { await product.close(); }
});

test("過期計畫、途中關閉與找不到原文都說明清楚並可重試；再次修改以前一版為底，前一版仍可查看", async ({ page }) => {
  test.setTimeout(LIMIT);
  const { product, site, at, run } = await world("retry", { plans: [[BOOK], [BOOK], [COLOR]], edits: ["hold", [{ ...FIX_BOOK, oldText: "'沒有這段'" }], [FIX_BOOK], [FIX_COLOR]] }), { claude } = product, main = page.getByRole("main");
  try {
    await page.goto(`${at}/change/${run}`);
    await provideSource(page, site);

    // 計畫產生後，使用者又改了自己的檔案。
    writeFileSync(join(site, "hours.html"), LIBRARY["hours.html"]!.replace("九點", "十點"));
    const original = hashes(site);
    await press(page, "確認並修改副本");
    await expect(main).toContainText("依據的內容在產生計畫後改過了");
    await expect(page.getByRole("button", { name: "確認並修改副本" })).toHaveCount(0);
    expect([product.revisionIds(), claude.count.edits, hashes(site)]).toEqual([[], 0, original]);
    await checkLayout(page, "accept-stale");
    await follow(page, "重新讀取原始碼");
    await provideSource(page, site);

    // 修改到一半，程式被強制結束。
    await press(page, "確認並修改副本");
    await expect(heading(page)).toContainText("正在修改副本");
    await expect.poll(() => claude.count.edits).toBe(1);
    await product.kill();
    await expect(main).toContainText("讀不到最新進度");
    await product.start();
    await expect(heading(page)).toContainText("修改沒有完成", { timeout: 30_000 });
    await expect(main).toContainText("本工具在修改途中關閉");
    await expect(page.getByRole("button", { name: /下載修改檔/ })).toHaveCount(0);
    expect([claude.count.edits, hashes(site), hashes(product.copy(revisionIn(page)))]).toEqual([1, original, original]); // 重新啟動後沒有自己重做
    await checkLayout(page, "accept-interrupted");

    // 同一份計畫再試一次，這次找不到原文。
    await follow(page, "回計畫再試一次");
    await press(page, "確認並修改副本");
    await expect(heading(page)).toContainText("修改沒有完成", { timeout: 30_000 });
    await expect(main).toContainText("在 app.js 找不到要修改的那段內容");
    await expect(main).toContainText("你的原始檔沒有改變");
    expect(hashes(product.copy(revisionIn(page)))).toEqual(original);

    await follow(page, "回原計畫");
    await press(page, "確認並修改副本");
    await expect(heading(page)).toContainText("修改完成", { timeout: SLOW });
    await expect(heading(page)).toContainText("修改版第 3 版");
    const third = revisionIn(page), copy = hashes(product.copy(third));

    // 再次修改：以第 3 版為底。
    await follow(page, "再次修改");
    await page.getByLabel(/^說明/).fill("按鈕顏色再深一點");
    await press(page, "產生修改計畫");
    await expect(heading(page)).toContainText("草稿・第 1 版");
    await expect(main).toContainText("以修改版第 3 版為基礎");
    await press(page, "確認並修改副本");
    await expect(heading(page)).toContainText("修改版第 4 版", { timeout: SLOW });
    await expect(heading(page)).toContainText("修改完成", { timeout: SLOW });
    const fourth = revisionIn(page), latest = hashes(product.copy(fourth));
    expect(await product.get(`/revisions/${fourth}`)).toMatchObject({ status: "ready", baseRevisionId: third });
    expect(Object.keys(copy).filter((path) => copy[path] !== latest[path])).toEqual(["style.css"]); // 前一版的修正仍在
    expect([hashes(product.copy(third)), hashes(site)]).toEqual([copy, original]);

    await page.goto(`${at}/change/${run}/${third}`);
    await expect(heading(page)).toContainText("修改版第 3 版");
    await expect.poll(() => page.locator(".capture img").evaluateAll((all) => all.length > 0 && all.every((img) => (img as HTMLImageElement).naturalWidth === 1280))).toBe(true);
    expect(product.runIds()).toEqual([run]);
    expect(claude.count).toEqual({ decision: 0, judgment: 0, analysis: 0, plan: 3, edits: 4 });
    expect(claude.problems).toEqual([]);
  } finally { await product.close(); }
});
