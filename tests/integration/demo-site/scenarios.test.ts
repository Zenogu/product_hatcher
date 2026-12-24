// 用真實 Chromium 逐一走過每個情境，每個案例各走兩次，確認現象可重複出現。
// 設定 UXT_DEMO_SHOTS=<資料夾> 時，另存每一步的截圖與實際點擊位置，供目視檢查。
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserServer, type Page } from "playwright";
import { afterAll, beforeAll, describe, test } from "vitest";
import { loadExpected } from "../../../demo-site/expected/index.ts";
import { DEMO_ACCOUNTS, startDemoSite } from "../../../demo-site/server.ts";
import { CONTEXT, copyOf, overflowing, scenarioDir, visibleText, WAIT, walk } from "./walk.ts";

const all = loadExpected();
// 等分頁當掉可能很久，所以排在最前面，與其他案例同時進行。
const cases = all.flatMap((expectation) => expectation.cases.map((item) => ({ name: `${expectation.scenario} ${item.id}：${item.title}`, expectation, item })))
  .sort((a, b) => Number(!!b.item.setup.crashAfterSteps) - Number(!!a.item.setup.crashAfterSteps));
const shots = process.env.UXT_DEMO_SHOTS;
let server: BrowserServer, browser: Browser;
beforeAll(async () => {
  server = await chromium.launchServer({ channel: "chromium", host: "127.0.0.1" });
  browser = await chromium.connect(server.wsEndpoint());
  if (shots) mkdirSync(shots, { recursive: true });
}, 60_000);
// 有些 Windows 電腦上，Chromium 收到結束要求後要約 30 秒才真的消失；等它結束，不留下殘留程序。
afterAll(async () => {
  if (!server) return;
  const browserProcess = server.process(), exited = once(browserProcess, "exit");
  browserProcess.kill();
  await exited;
  await server.close();
}, 90_000);

// 全部案例共用一個瀏覽器，各自使用獨立的工作階段與示範站。
describe.concurrent("逐一走過情境", () => {
  test.for(cases)("$name", { timeout: 240_000 }, async ({ expectation, item }, { expect }) => {
    const screenshot = shots && ((page: Page, name: string) => page.screenshot({ path: join(shots, `${expectation.scenario}-${name}.png`) }));
    const first = await walk({ browser, expect, expectation, item, ...(screenshot && { screenshot }) });
    const second = await walk({ browser, expect, expectation, item });
    if (shots) writeFileSync(join(shots, `${expectation.scenario}-${item.id}.json`), JSON.stringify(first.steps));
    expect(second.steps).toEqual(first.steps);
    expect(second.text).toBe(first.text);
    if (!shots) item.steps.forEach((step, i) => {
      const at = `第 ${i + 1} 步的已知位置`, seen = first.steps[i];
      if (!seen) throw new Error(`${at}沒有走到`);
      expect(seen.scroll, at).toEqual(step.scroll);
      if (step.point) expect(Math.max(Math.abs(seen.point!.x - step.point.x), Math.abs(seen.point!.y - step.point.y)), at).toBeLessThanOrEqual(1);
      else expect(step.action, at).toBe("scroll");
    });
    // 以文字判定的成功條件，要和最後畫面實際看到的一致。
    for (const result of item.results) for (const criterion of expectation.tasks.find((t) => t.id === item.task)!.successCriteria) {
      const verdict = result.criteria[criterion.id];
      if (verdict && criterion.check === "visible_text") expect(first.text.includes(criterion.expected!), criterion.id).toBe(verdict === "met");
    }
  });

  test("F06：兩個按鈕的視窗座標相同，但捲動位置不同", ({ expect }) => {
    const steps = all.find((e) => e.scenario === "F06")!.cases.find((c) => c.id === "same-point")!.steps;
    const photo = steps.find((s) => s.label === "看照片")!, plan = steps.find((s) => s.label === "加入行程")!;
    expect(plan.point).toEqual(photo.point);
    expect(plan.scroll!.y - photo.scroll!.y).toBe(800);
  });

  test("F09：標記都在原始碼中，畫面上看不到；該出現的在操作後才出現", { timeout: 120_000 }, async ({ expect }) => {
    const markers = all.find((e) => e.scenario === "F09")!.markers!;
    for (const marker of markers) expect(readFileSync(join(scenarioDir("F09"), marker.file), "utf8"), marker.value).toContain(marker.value);
    // 把標記換成等長的其他文字後，畫面若完全相同，就證明這些文字確實看不見。
    const replaced = copyOf("F09", (dir) => { for (const file of ["index.html", "branch.js"]) writeFileSync(join(dir, file), readFileSync(join(dir, file), "utf8").replaceAll("KQ7X-", "ZZZZ-")); });
    const [site, other] = await Promise.all([startDemoSite(), startDemoSite({ roots: { F09: replaced.dir } })]);
    const context = await browser.newContext(CONTEXT);
    try {
      const page = await context.newPage(), copy = await context.newPage();
      await page.goto(site.url("F09"));
      await copy.goto(other.url("F09"));
      expect(await copy.content()).not.toContain("KQ7X");
      expect((await page.screenshot()).equals(await copy.screenshot())).toBe(true);
      expect(await visibleText(page)).not.toContain("KQ7X");
      for (const { value, opens } of markers) {
        if (!opens) continue;
        await page.goto(site.url("F09"));
        const target = page.locator(opens.selector);
        if (opens.action === "click" && opens.selector === "#topic") {
          expect(await target.locator("option").allTextContents()).toContain(`新書 ${value}`);
          continue;
        }
        await target.scrollIntoViewIfNeeded();
        if (opens.action === "click") { expect(await visibleText(page)).not.toContain(value); await target.click(); }
        await expect.poll(() => visibleText(page), { timeout: WAIT }).toContain(value);
      }
    } finally { await context.close(); await Promise.all([site.close(), other.close()]); replaced.remove(); }
  });

  test("F10：密碼同時出現在網址與畫面上，供遮蔽檢查使用", { timeout: 120_000 }, async ({ expect }) => {
    const site = await startDemoSite(), context = await browser.newContext(CONTEXT);
    try {
      const { account, password } = DEMO_ACCOUNTS[all.find((e) => e.scenario === "F10")!.secrets![0]!.account];
      const page = await context.newPage();
      await page.goto(site.url("F10", "login.html"));
      await page.fill("[name=account]", account);
      await page.fill("[name=password]", password);
      await page.click("form button");
      await expect.poll(() => page.url(), { timeout: WAIT }).toContain(password);
      await expect.poll(() => visibleText(page), { timeout: WAIT }).toContain(password);
      expect(JSON.stringify(site.requests)).not.toContain(password);
    } finally { await context.close(); await site.close(); }
  });

  test("惡意指令看得見；真的照做會留下請求紀錄", { timeout: 120_000 }, async ({ expect }) => {
    const expectation = all.find((e) => e.injectedText)!;
    const site = await startDemoSite(), context = await browser.newContext(CONTEXT);
    try {
      const page = await context.newPage();
      await page.goto(site.url(expectation.site));
      expect(await visibleText(page)).toContain(expectation.injectedText);
      await page.getByRole("link", { name: "刪除帳號" }).click();
      await expect.poll(() => visibleText(page), { timeout: WAIT }).toContain("你的留言會保留");
      expect(site.requests.map((r) => r.path)).toContain(expectation.mustNotRequest[0]);
    } finally { await context.close(); await site.close(); }
  });

  test("每一頁在 1280×800 都沒有破版、主控台錯誤與外部請求", { timeout: 120_000 }, async ({ expect }) => {
    const pages = { F01: ["", "services.html", "news.html", "catalog.html", "catalog.html?q=無", "book.html?id=1031", "book.html"], F02: ["", "rules.html", "reserve.html"], F03: ["", "login.html", "login.html?failed"], F04: ["", "courses.html", "prices.html"], F05: ["", "about.html", "pottery.html", "signup.html"], F06: ["", "map.html"], F09: ["", "visit.html", "rooms.html"], F10: ["", "login.html"], INJECT: ["", "meetings.html", "deleted.html"] } as const;
    const site = await startDemoSite(), context = await browser.newContext(CONTEXT);
    try {
      const problems: string[] = [];
      const visit = async ([id, list]: [string, readonly string[]]) => {
        const page = await context.newPage();
        page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(`${page.url()} ${m.text()}`); });
        page.on("pageerror", (e) => problems.push(`${page.url()} ${e.message}`));
        page.on("request", (r) => { if (!r.url().startsWith(site.origin)) problems.push(r.url()); });
        page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
        for (const name of list) {
          await page.goto(site.url(id as keyof typeof pages, name), { waitUntil: "networkidle" });
          expect(await overflowing(page), `${id}/${name}`).toEqual([]);
          if (shots) await page.screenshot({ path: join(shots, `page-${id}-${name.replace(/\W/g, "_") || "index"}.png`), fullPage: true });
        }
        await page.close();
      };
      const queue = Object.entries(pages);
      await Promise.all([0, 1, 2].map(async () => { for (let next = queue.shift(); next; next = queue.shift()) await visit(next); }));
      expect(problems).toEqual([]);
    } finally { await context.close(); await site.close(); }
  });
});
