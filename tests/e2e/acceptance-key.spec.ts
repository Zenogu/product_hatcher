// 沒有金鑰、金鑰失效、額度不足時，真正的後端在各頁的說明。只有 Claude 是本機假伺服器。
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startDemoSite } from "../../demo-site/server.ts";
import { files, openStorage } from "../../src/server/storage/index.ts";
import { expected, KEY, leaks, prepareProject, processesUsing, startClaude, startProduct, type Mode } from "../acceptance/world.ts";
import { seed } from "../integration/export/support.ts";
import { hashes, writeTree } from "../integration/revision/product.ts";
import * as cases from "../unit/report/fixtures.ts";

test.use({ actionTimeout: 15_000 });
const BAD = "sk-ant-FAKE-WRONG-KEY-3F8J1Z", SLOW = 180_000, main = (page: Page) => page.getByRole("main"), press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
async function shoot(page: Page, name: string) {
  if (!process.env.UXT_SHOTS) return;
  mkdirSync(process.env.UXT_SHOTS, { recursive: true });
  await page.screenshot({ path: join(process.env.UXT_SHOTS, `accept-key-${name}.png`), fullPage: true });
}

test("沒有金鑰、金鑰失效、額度不足：每一頁都說明原因與下一步，不留下半成品", async ({ page }) => {
  test.setTimeout(900_000);
  const dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, "key-")), data = join(dir, "localappdata", "ux-agent-tester", "data"), full = cases.example("run_full"), stopped = cases.example("run_stopped");
  mkdirSync(data, { recursive: true });
  for (const run of [full, stopped]) await seed(data, run);
  const storage = await openStorage(data);
  await storage.write(files.project(full.run.projectId), full.run.snapshot.project);
  await storage.close();
  const source = writeTree(join(dir, "site"), { "index.html": '<!doctype html><meta charset="utf-8"><title>圖書館</title><button id="go">預約</button><script src="app.js"></script>', "app.js": "document.getElementById('go').addEventListener('clik', () => {});\n" }), original = hashes(source);
  const site = await startDemoSite(), claude = await startClaude({ plays: [{ scenario: "F02", goal: expected.get("F02")!.tasks[0]!.goal, cases: ["blocked"] }] }), p = await startProduct(dir, claude);
  const reports = `${p.url}/projects/${full.run.projectId}`;
  try {
    // 先用有效金鑰準備一個可以開始測試的專案，以及一個只檢查過網址的專案。
    await p.ok("PUT", "/settings/api-key", { apiKey: KEY });
    const ready = await prepareProject(p, site.origin, [0, 1, 2].map((i) => ({ scenario: "F02", task: "pickup", name: `任務 ${i}` })));
    const fresh = (await p.ok("POST", "/projects", { url: site.url("F01"), summary: "社區圖書館" })).projectId;
    await p.ok("POST", `/projects/${fresh}/access-check`);
    const runs = async () => (await p.ok("GET", `/projects/${ready.projectId}/runs`)).items;

    // 先留下一輪停止的測試，重測頁才有上一輪可以沿用。
    const earlier = (await p.ok("POST", "/runs", ready.request)).run.runId;
    await p.ok("POST", `/runs/${earlier}/stop`);
    await p.until(earlier, (v) => v.run.status === "stopped", 60_000);

    // 沒有金鑰：能做的先做，要用 Claude 的步驟直接說明並帶到設定。
    await p.ok("DELETE", "/settings/api-key");
    await page.goto(`${p.url}/settings`);
    await expect(main(page)).toContainText("連接你的 Claude 帳號");
    await shoot(page, "none-settings");
    // 貼上無效的金鑰：不儲存，畫面與日誌都不重複內容。
    await page.getByLabel("API 金鑰").fill(BAD);
    await press(page, "驗證並儲存");
    await expect(main(page)).toContainText("金鑰沒有通過驗證，尚未儲存", { timeout: 30_000 });
    await shoot(page, "invalid-settings");
    expect(await p.ok("GET", "/settings")).toMatchObject({ apiKeyConfigured: false });
    expect([await page.content(), p.log()].filter((x) => x.includes(BAD))).toEqual([]);
    for (const [name, url, text] of [
      ["site", `${p.url}/projects/${fresh}/site`, "產生人設需要金鑰"], ["tasks", `${p.url}/projects/${ready.projectId}/tasks`, "開始測試需要金鑰"], ["change", `${reports}/change/${full.run.runId}`, "產生修改計畫需要金鑰"],
    ] as const) {
      await page.goto(url);
      await expect(main(page), name).toContainText(text);
      await shoot(page, `none-${name}`);
    }
    // 重測頁目前按下「開始測試」後才說明（驗收文件列為已知限制），而且不會建立新的一輪。
    await page.goto(`${p.url}/projects/${ready.projectId}/report/${earlier}/retest`);
    await press(page, "開始測試");
    await expect(main(page)).toContainText("開始測試需要金鑰");
    await shoot(page, "none-retest");
    expect(await runs()).toHaveLength(1);
    await page.goto(`${reports}/report/${stopped.run.runId}`);
    await press(page, "開始分析");
    await page.getByRole("dialog").getByRole("button", { name: "開始分析" }).click();
    await expect(page.getByRole("alert")).toContainText("金鑰");
    await shoot(page, "none-analysis");
    expect((await p.call("POST", "/runs", ready.request)).body.error.code).toBe("api_key_missing");
    // 已有的報告不需要金鑰就能匯出。
    expect((await fetch(`${p.url}/api/v1/runs/${full.run.runId}/export.zip`)).status).toBe(200);

    // 金鑰失效（存好之後被撤銷）與額度不足：畫面說明不同，內容都沒有改變。
    await p.ok("PUT", "/settings/api-key", { apiKey: KEY });
    for (const [mode, code, texts] of [
      ["rejected", "model_auth_failed", { generate: "Claude 金鑰無法使用，沒有產生人設", run: "Claude 金鑰無效", next: "前往 Claude 設定", plan: "Claude 金鑰無法使用，沒有產生計畫" }],
      ["quota", "model_quota_exceeded", { generate: "Claude 額度不足，沒有產生人設", run: "Claude 額度不足", next: "準備重新測試", plan: "Claude 額度不足，沒有產生計畫" }],
    ] as [Mode, string, Record<"generate" | "run" | "next" | "plan", string>][]) {
      claude.state.mode = mode;
      await page.goto(`${p.url}/projects/${fresh}/site`);
      await press(page, "產生人設");
      await expect(page.getByRole("alert")).toContainText(texts.generate, { timeout: SLOW });
      await shoot(page, `${mode}-personas`);
      expect((await p.call("GET", `/projects/${fresh}/persona-set`)).status).toBe(404);

      await page.goto(`${p.url}/projects/${ready.projectId}/tasks`);
      await press(page, "開始測試");
      await expect(page.getByRole("heading", { level: 1 })).toContainText("測試中止", { timeout: SLOW });
      await expect(main(page)).toContainText(texts.run);
      await expect(main(page)).toContainText(mode === "rejected" ? "請更換金鑰" : "請到 Claude 主控台確認額度");
      await expect(page.locator(".decision").getByRole("link", { name: texts.next })).toBeVisible();
      await shoot(page, `${mode}-run`);
      const [last] = await runs(), view = await p.ok("GET", `/runs/${last.runId}`);
      expect(view.run).toMatchObject({ status: "failed", stopReason: "run_failed", error: { code }, analysisStatus: "not_started" });
      expect(view.attempts.map((a: any) => a.outcome ?? a.scheduleStatus)).toEqual(["execution_error", ...Array(17).fill("not_run")]);

      await page.goto(`${reports}/report/${stopped.run.runId}`);
      await page.getByRole("button", { name: /^(開始|重新)分析$/ }).click();
      const dialog = page.getByRole("dialog").getByRole("button", { name: "開始分析" });
      if (mode === "rejected") await dialog.click(); // 失敗之後是「重新分析」，不再詢問
      await expect.poll(async () => (await p.ok("GET", `/runs/${stopped.run.runId}/report`)).analysis, { timeout: SLOW }).toMatchObject({ status: "failed", message: expect.stringContaining(texts.run) });
      await expect(main(page)).toContainText(`問題整理沒有完成：${texts.run}`, { timeout: 30_000 });
      await expect(page.locator(".decision")).toContainText("重新分析");
      await shoot(page, `${mode}-analysis`);
      test.info().annotations.push({ type: `${mode}：分析失敗的說明`, description: (await p.ok("GET", `/runs/${stopped.run.runId}/report`)).analysis.message });

      await page.goto(`${reports}/change/${full.run.runId}`);
      await page.getByLabel(/^位置/).fill(source);
      await page.getByRole("radio", { name: /^同一版/ }).check();
      await page.getByLabel(/^補充說明/).fill("與受測網站相同。");
      await press(page, "產生修改計畫");
      await expect(page.getByRole("alert")).toContainText(texts.plan, { timeout: SLOW });
      await shoot(page, `${mode}-plan`);

      await page.goto(`${p.url}/settings`);
      await expect(main(page)).toContainText("金鑰來源");
      await shoot(page, `${mode}-settings`);
      test.info().annotations.push({ type: `${mode}：設定頁`, description: (await page.locator("dl.facts").first().innerText()).replaceAll("\n", " ") });
    }
    expect((await p.ok("GET", `/projects/${full.run.projectId}/changes`)).items.filter((x: any) => x.plan)).toEqual([]);
    expect(hashes(source)).toEqual(original);

    // 恢復之後同一個專案可以繼續。
    claude.state.mode = "ok";
    await page.goto(`${p.url}/projects/${fresh}/site`);
    await press(page, "產生人設");
    await expect(page.getByRole("article")).toHaveCount(6, { timeout: SLOW });
    expect(claude.problems).toEqual([]);
    for (const { type, description } of test.info().annotations) console.log(`${type}：${description}`);
  } finally { await p.stop(); claude.close(); await site.close(); }
  await expect.poll(() => processesUsing(dir), { timeout: 120_000 }).toEqual([]);
  expect(leaks(dir, [KEY, BAD])).toEqual([]);
});

test("機密搜尋本身有效：原文、UTF-16、網址編碼、Base64 與檔名都找得到，沒有機密時不誤報", () => {
  const dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, "scan-")), secret = "FAKE 密碼+scan/1234567890";
  const forms = { "plain.txt": `x${secret}y`, "utf16.txt": Buffer.from(secret, "utf16le"), "url.txt": encodeURIComponent(secret), ...Object.fromEntries([0, 1, 2].map((n) => [`base64-${n}.txt`, Buffer.from(`${"a".repeat(n)}${secret}`).toString("base64")])) };
  for (const [name, content] of Object.entries(forms)) writeFileSync(join(dir, name), content);
  writeFileSync(join(dir, "clean.txt"), "沒有機密");
  expect(leaks(dir, [secret]).map((x) => basename(x.split("：")[0]!)).sort()).toEqual(Object.keys(forms).sort());
  writeFileSync(join(dir, "name-FAKE123456.txt"), "");
  expect(leaks(dir, ["FAKE123456"])).toHaveLength(1);
});
