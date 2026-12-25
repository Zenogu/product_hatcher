import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

export const WIDTHS = [{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }];

/** 收集主控台訊息、程式錯誤與外部請求。瀏覽器自己對失敗回應印出的一行另外放，因為無法避免。 */
export function watch(page: Page) {
  const seen = { problems: [] as string[], failedLoads: [] as string[], external: [] as string[], all: [] as string[] };
  page.on("console", (message) => {
    seen.all.push(message.text());
    if (message.text().startsWith("Failed to load resource")) seen.failedLoads.push(message.text());
    else if (["error", "warning"].includes(message.type())) seen.problems.push(message.text());
  });
  page.on("pageerror", (error) => { seen.all.push(String(error.stack)); seen.problems.push(error.message); });
  page.on("request", (request) => { if (!/^(http:\/\/127\.0\.0\.1:\d+\/|data:|blob:)/.test(request.url())) seen.external.push(request.url()); });
  return seen;
}

/** 有沒有水平捲動、文字被裁掉，或互不包含的文字、按鈕、欄位疊在一起。有對話框時只看對話框裡面。 */
export const layoutProblems = (page: Page) => page.evaluate(() => {
  const root = document.querySelector("dialog[open]") ?? document.body, name = (e: Element) => `${e.tagName}.${e.className} ${(e.textContent ?? "").slice(0, 20)}`;
  const visible = (e: Element) => !e.closest(".sr-only, .uxt-report .sr") && e.checkVisibility() && getComputedStyle(e).opacity !== "0";
  const all = [...root.querySelectorAll("*")].filter(visible);
  const overflow = [document.documentElement, ...all].filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => `超出 ${name(e)}`);
  const items = all.filter((e) => e.matches("button, a, input, select, textarea, .tag") || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()));
  // 對話框內捲到看不見的部分不算重疊，先裁到可見範圍。
  const boxes = items.map((e) => {
    const r = e.getBoundingClientRect(), clip = e.closest(".dialog-body")?.getBoundingClientRect();
    return { e, left: r.left, right: r.right, top: Math.max(r.top, clip?.top ?? -Infinity), bottom: Math.min(r.bottom, clip?.bottom ?? Infinity) };
  });
  const overlap: string[] = [];
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    if (a.e.contains(b.e) || b.e.contains(a.e)) return;
    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) overlap.push(`重疊 ${name(a.e)} ／ ${name(b.e)}`);
  }));
  return [...overflow, ...overlap];
});

/** 三種寬度都檢查版面。設定 UXT_SHOTS 時另存截圖到那個資料夾（請放在 repo 外）。 */
export async function checkLayout(page: Page, name: string) {
  for (const size of WIDTHS) {
    await page.setViewportSize(size);
    expect(await layoutProblems(page), `${name} ${size.width}px`).toEqual([]);
    if (!process.env.UXT_SHOTS) continue;
    mkdirSync(process.env.UXT_SHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.UXT_SHOTS, `${name}-${size.width}.png`), animations: "disabled" });
  }
}
