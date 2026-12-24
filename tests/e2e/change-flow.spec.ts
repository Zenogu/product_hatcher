// 真前後端：報告 → 來源 → 計畫 → 確認 → 前後對照 → 差異 → 匯出。真正的後端與測試瀏覽器；只有 Claude 是本機假伺服器。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { buildApp } from "../../src/server/app.ts";
import { loadConfig } from "../../src/server/config.ts";
import { files, openStorage } from "../../src/server/storage/index.ts";
import { seed } from "../integration/export/support.ts";
import * as cases from "../unit/report/fixtures.ts";
import { checkLayout, watch } from "./helpers.ts";

const SITE: Record<string, string> = {
  "index.html": '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>圖書館</title><link rel="stylesheet" href="style.css"></head><body><h1>圖書館</h1><a href="events/1.html">活動</a></body></html>\n',
  "events/1.html": '<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>活動</title><link rel="stylesheet" href="../style.css"></head><body><h1>活動</h1><button id="book">預約</button><p id="done"></p><script src="../app.js"></script></body></html>\n',
  "app.js": "document.querySelector('#book').addEventListener('clik', () => { document.querySelector('#done').textContent = '已預約'; });\n",
  "style.css": "body { margin: 40px; }\nbutton { color: #999; }\n",
};
const listen = async (server: Server) => { await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); return (server.address() as AddressInfo).port; };
const close = (server: Server) => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); });
const hashes = (dir: string) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => { const path = join(f.parentPath, f.name); return [path.slice(dir.length), createHash("sha256").update(readFileSync(path)).digest("hex")]; }).sort());

/** 第一次問計畫、第二次問修改內容；修改內容要帶回計畫項目的編號。 */
function fakeClaude(prompts: string[]) {
  return createServer(async (request, response) => {
    let text = "";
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
  test.setTimeout(300_000);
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
