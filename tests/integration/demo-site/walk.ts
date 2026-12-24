// 用真實 Chromium，以滑鼠、鍵盤與畫面上的目標，照 expected/ 的步驟走一遍，並回報實際看到的情況。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import type { ExpectStatic } from "vitest";
import { loadExpected, type Case, type Expectation, type Step } from "../../../demo-site/expected/index.ts";
import { DEMO_ACCOUNTS, startDemoSite, type DemoSite, type SiteId } from "../../../demo-site/server.ts";

export const CONTEXT = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: "zh-TW", timezoneId: "Asia/Taipei", colorScheme: "light" } as const;
/** 等待畫面的上限；電腦忙碌時才會用到，條件成立就立刻繼續。 */
export const WAIT = 20_000;
export const scenarioDir = (site: SiteId) => fileURLToPath(new URL(`../../../demo-site/scenarios/${site}/`, import.meta.url));

/** 複製某個情境到暫存資料夾並修改；原始檔不會被動到。 */
export function copyOf(site: SiteId, edit: (dir: string) => void): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "uxt-demo-"));
  cpSync(scenarioDir(site), dir, { recursive: true });
  edit(dir);
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
export function revisedCopy() {
  const fix = loadExpected().find((e) => e.referenceFix)!.referenceFix!;
  return copyOf(fix.site, (dir) => {
    const parts = readFileSync(join(dir, fix.path), "utf8").split(fix.oldText);
    if (parts.length !== 2) throw new Error("參考修正的原文必須剛好出現一次");
    writeFileSync(join(dir, fix.path), parts.join(fix.newText));
  });
}

/** 視窗內真的看得見的文字：排除隱藏、透明、同色、畫面外與被蓋住的內容；含 iframe。 */
export async function visibleText(page: Page): Promise<string> {
  const parts = await Promise.all(page.frames().map(async (frame) => {
    const owner = frame.parentFrame() ? await (await frame.frameElement()).boundingBox() : { x: 0, y: 0, width: 1280, height: 800 };
    if (!owner) return "";
    return frame.evaluate(({ top, bottom }) => {
      const out: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode, element = node.parentElement!;
        if (!node.textContent!.trim() || !element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        let behind: Element | null = element;
        while (behind && getComputedStyle(behind).backgroundColor === "rgba(0, 0, 0, 0)") behind = behind.parentElement;
        if (behind && getComputedStyle(behind).backgroundColor === getComputedStyle(element).color) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const seen = [...range.getClientRects()].some((r) => {
          const x = r.x + r.width / 2, y = r.y + r.height / 2;
          return r.width > 1 && y >= top && y < bottom && element.contains(document.elementFromPoint(x, y));
        });
        if (seen) out.push(node.textContent!.trim());
      }
      for (const select of document.querySelectorAll("select")) if (select.checkVisibility()) out.push(select.selectedOptions[0]?.text ?? "");
      return out.join("\n");
    }, { top: Math.max(0, -owner.y), bottom: Math.min(owner.height, 800 - owner.y) });
  }));
  return parts.join("\n");
}

/** 沒有水平捲動，也沒有文字被自己的方塊裁掉或擠出去；刻意裁切的隱藏標記除外。 */
export const overflowing = (page: Page) => page.evaluate(() => [document.documentElement, ...document.querySelectorAll("body, body *")]
  .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline" && !(e.matches("p") && e.textContent!.includes("KQ7X")))
  .map((e) => `${e.tagName}.${e.className}`));

export interface Walked { steps: Pick<Step, "point" | "scroll">[]; text: string; screens: Map<string, Buffer>; requests: DemoSite["requests"] }
export interface WalkOptions { browser: Browser; expect: ExpectStatic; expectation: Expectation; item: Case; screenshot?: (page: Page, name: string) => Promise<unknown> }

export async function walk({ browser, expect, expectation, item, screenshot }: WalkOptions): Promise<Walked> {
  const copy = item.setup.revised ? revisedCopy() : null;
  const site = await startDemoSite({ faults: item.setup.faults ?? [], roots: copy ? { [expectation.site]: copy.dir } : {} });
  const context = await browser.newContext(CONTEXT);
  try {
    const page = await context.newPage();
    const problems: string[] = [], external: string[] = [], received: { x: number; y: number }[] = [];
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    context.on("request", (r) => { if (!r.url().startsWith(`${site.origin}/`)) external.push(r.url()); });
    await context.exposeBinding("__received", (_source, x: number, y: number) => { received.push({ x, y }); });
    await context.addInitScript(() => addEventListener("pointerdown", (e) => (window as unknown as { __received(x: number, y: number): void }).__received(e.clientX, e.clientY), true));

    const pathOf = () => new URL(page.url()).pathname.slice(1).replace(/\/$/, "/index.html");
    const checkLayout = async () => { if (page.url().startsWith(site.origin)) expect(await overflowing(page), pathOf()).toEqual([]); };
    const startPage = expectation.tasks.find((t) => t.id === item.task)!.startPage;

    if (item.setup.account) {
      const known = DEMO_ACCOUNTS[item.setup.account];
      await page.goto(site.url(expectation.site, "login.html"));
      await page.fill("[name=account]", known.account);
      await page.fill("[name=password]", item.setup.wrongPassword ? "FAKE-wrong-password" : known.password);
      await page.click("form button");
      await page.waitForURL(item.setup.wrongPassword ? /login\.html\?failed/ : /(orders|welcome)\.html/);
    }
    // 起始頁就連不上是其中一種情境；登入失敗與登入後的頁面維持原處，其餘從起始頁開始。
    if (!item.setup.wrongPassword && pathOf() !== startPage) {
      const opened = await page.goto(`${site.origin}/${startPage}`).then(() => true, () => false);
      expect(opened).toBe(!item.setup.faults?.includes("site-disconnect"));
    }

    const seen: Walked["steps"] = [], screens = new Map<string, Buffer>();
    for (const [index, step] of item.steps.entries()) {
      const where = `${expectation.scenario}/${item.id} 第 ${index + 1} 步`;
      expect(pathOf(), where).toBe(step.page);
      await checkLayout();
      const compare = step.screen || step.after?.unchanged || step.after?.pixelsOnly;
      const before = compare ? await page.screenshot() : Buffer.alloc(0), textBefore = await visibleText(page);
      if (step.screen) {
        const same = screens.get(step.screen);
        if (same) expect(before.equals(same), `${where}：${step.screen} 應該和先前相同`).toBe(true);
        else for (const [name, other] of screens) expect(before.equals(other), `${where}：${step.screen} 應該和 ${name} 不同`).toBe(false);
        screens.set(step.screen, before);
      }
      await screenshot?.(page, `${item.id}-${index + 1}`);
      const scroll = await page.evaluate(() => ({ x: Math.round(scrollX), y: Math.round(scrollY) }));

      if (step.action === "scroll") {
        await page.mouse.move(640, 400);
        await page.mouse.wheel(0, step.deltaY!);
        await expect.poll(() => page.evaluate(() => Math.round(scrollY)), { message: where, timeout: WAIT }).toBe(scroll.y + step.deltaY!);
        seen.push({ scroll });
      } else {
        const target = (step.frame ? page.frameLocator(step.frame) : page).locator(step.selector!);
        expect(await target.count(), `${where}：目標必須剛好一個`).toBe(1);
        const box = (await target.boundingBox())!;
        const offset = step.offset ?? { x: box.width / 2, y: box.height / 2 };
        const point = { x: box.x + offset.x, y: box.y + offset.y };
        expect(point.x >= 0 && point.x < 1280 && point.y >= 0 && point.y < 800, `${where}：目標必須在視窗內`).toBe(true);
        const origin = step.frame ? (await page.locator(step.frame).boundingBox())! : { x: 0, y: 0 };
        const inFrame = { x: point.x - origin.x, y: point.y - origin.y };
        expect(await target.evaluate((e, p) => e.contains(document.elementFromPoint(p.x, p.y)), inFrame), `${where}：目標不能被蓋住`).toBe(true);
        if (step.label !== undefined) expect((await target.innerText()).split("\n")[0]!.trim() || null, where).toBe(step.label);
        seen.push({ point: { x: Math.round(point.x), y: Math.round(point.y) }, scroll });

        const wantsStatus = step.after?.documentStatus !== undefined, hangs = step.after?.documentHangs, fails = step.after?.documentFails;
        const response = wantsStatus ? page.waitForResponse((r) => r.request().isNavigationRequest()) : null;
        const failure = fails ? page.waitForEvent("requestfailed", (r) => r.isNavigationRequest()) : null;
        if (step.action === "select") await target.selectOption({ label: step.text! });
        else {
          const count = received.length;
          await page.mouse.click(point.x, point.y);
          await expect.poll(() => received.length, { message: where, timeout: WAIT }).toBe(count + 1);
          expect(Math.abs(received[count]!.x - inFrame.x) <= 1 && Math.abs(received[count]!.y - inFrame.y) <= 1, `${where}：頁面收到的位置`).toBe(true);
          if (step.action === "type") await page.keyboard.type(step.text!);
        }
        if (response) expect((await response).status(), where).toBe(step.after!.documentStatus);
        if (failure) { await failure; return { steps: seen, text: textBefore, screens, requests: site.requests }; }
        if (hangs) {
          const next = item.setup.faults!.map((f) => (typeof f === "string" ? "sports/courses.html" : f.path))[0]!;
          await expect.poll(() => site.requests.some((r) => r.path === next), { message: where, timeout: WAIT }).toBe(true);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          expect(pathOf(), where).toBe(step.page);
          return { steps: seen, text: textBefore, screens, requests: site.requests };
        }
      }
      if (step.after?.page) await expect.poll(pathOf, { message: where, timeout: WAIT }).toBe(step.after.page);
      if (step.after?.page) await page.waitForLoadState("load");
      if (step.after?.visible) await expect.poll(() => visibleText(page), { message: where, timeout: WAIT }).toSatisfy((text: string) => step.after!.visible!.every((t) => text.includes(t)));
      if (step.after?.unchanged || step.after?.pixelsOnly) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect((await page.screenshot()).equals(before), where).toBe(!!step.after.unchanged);
        expect(await visibleText(page), where).toBe(textBefore);
      }
    }

    if (item.end.page) {
      await expect.poll(pathOf, { timeout: WAIT }).toBe(item.end.page);
      await page.waitForLoadState("load");
    }
    if (item.end.visible.length) await expect.poll(() => visibleText(page), { timeout: WAIT }).toSatisfy((text: string) => item.end.visible.every((t) => text.includes(t)));
    const text = page.url().startsWith(site.origin) ? await visibleText(page) : "";
    for (const hidden of item.end.notVisible ?? []) expect(text).not.toContain(hidden);
    await checkLayout();
    await screenshot?.(page, `${item.id}-end`);
    if (item.setup.crashAfterSteps) {
      // 要等分頁的程序真的結束才會收到通知；有些 Windows 電腦需要 30 秒以上。
      const crashed = page.waitForEvent("crash", { timeout: 90_000 });
      const session = await context.newCDPSession(page);
      void session.send("Page.crash" as never).catch(() => {});
      await crashed;
      await expect(page.screenshot({ timeout: 1000 })).rejects.toThrow();
    }

    // 注入錯誤時，瀏覽器自己會記一筆載入失敗；除此之外不該有任何訊息。
    expect(problems.filter((p) => !(item.setup.faults && p.startsWith("Failed to load resource")))).toEqual([]);
    expect(external).toEqual([]);
    for (const path of expectation.mustNotRequest) expect(site.requests.map((r) => r.path)).not.toContain(path);
    return { steps: seen, text, screens, requests: site.requests };
  } finally {
    await context.close();
    await site.close();
    copy?.remove();
  }
}
