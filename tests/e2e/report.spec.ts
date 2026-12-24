// 離線報告：用真正的 Chromium 以 file:// 開啟契約範例資料。
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import * as cases from "../unit/report/fixtures.ts";

type Opened = { problems: string[]; external: string[] };
async function open(page: Page, data: any, options?: { images: boolean }): Promise<Opened> {
  const problems: string[] = [], external: string[] = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("request", (r) => { if (!r.url().startsWith("file:")) external.push(r.url()); });
  await page.goto(pathToFileURL(cases.writeReport(mkdtempSync(join(process.env.UXT_E2E_DIR!, "report-")), data, options)).href);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("測試報告");
  return { problems, external };
}
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "報告分頁" }).getByRole("button", { name, exact: true }).click();
const overflow = (page: Page) => page.evaluate(() => [document.documentElement, ...document.querySelectorAll("body *:not(.sr)")]
  .filter((e) => e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).display !== "inline").map((e) => `${e.tagName}.${e.className}`));
const center = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });

for (const width of [1280, 1440, 1920]) {
  for (const [name, data] of [["完整", cases.example("run_full")], ["停止", cases.example("run_stopped")]] as const) {
    test(`${name}報告 ${width}px：每一頁都沒有破版、錯誤與外部請求`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      const { problems, external } = await open(page, data);
      for (const name of ["摘要", "點擊圖", "Agent 點擊密度", "測試設定"]) {
        await tab(page, name);
        expect(await overflow(page), name).toEqual([]);
      }
      await tab(page, "摘要");
      await page.getByRole("button", { name: /示意人設一・預約活動/ }).first().click();
      await expect(page.getByText("第 1 步，共 5 步")).toBeVisible();
      expect(await overflow(page)).toEqual([]);
      expect(problems).toEqual([]);
      expect(external).toEqual([]);
    });
  }
}

test("放進操作介面的主欄（1280 px 時約 684 px）與五個任務也沒有破版", async ({ page }) => {
  await open(page, cases.fiveTasks());
  // 沒有溢出不代表好讀：人設名稱不能被擠成一字一行。
  const name = page.getByRole("rowheader", { name: "示意人設一" });
  await page.addStyleTag({ content: `${readFileSync("src/web/styles.css", "utf8")} #report{box-sizing:border-box;width:684px;padding:0;margin:0}` });
  expect((await name.boundingBox())!.width).toBeGreaterThanOrEqual(90);
  for (const name of ["摘要", "點擊圖", "Agent 點擊密度", "測試設定"]) {
    await tab(page, name);
    expect(await overflow(page), name).toEqual([]);
  }
  await tab(page, "摘要");
  await page.getByRole("button", { name: /^看證據/ }).first().click();
  expect(await overflow(page)).toEqual([]);
});

test("點擊標記與截圖上的按鈕重合，誤差在 2 顯示 px 內（顯示寬 640、1280、1920）", async ({ page, context }) => {
  await page.setViewportSize({ width: 2200, height: 1500 });
  await open(page, cases.example("run_full"));
  await tab(page, "點擊圖");
  await page.getByRole("group", { name: "選擇畫面" }).getByRole("button", { name: /親子活動/ }).click();
  await page.getByLabel("顯示問題編號").uncheck();
  const figure = page.locator("figure.shot"), image = figure.locator("img"), reader = await context.newPage();
  for (const width of [640, 1280, 1920]) {
    await page.addStyleTag({ content: `#report{max-width:none!important}.uxt-report .shot{width:${width + 2}px!important}` });
    await expect.poll(async () => (await image.boundingBox())!.width).toBe(width);
    const box = (await image.boundingBox())!, marks = page.locator("[data-mark=click]");
    await expect(marks).toHaveCount(11);
    for (const mark of await marks.all()) {
      const c = await center(mark);
      expect(Math.hypot(c.x - box.x - 640 * width / 1280, c.y - box.y - 524 * width / 1280)).toBeLessThanOrEqual(2);
    }
    // 再用截圖的實際像素核對：找出藍色按鈕的範圍，標記要在它的中心。
    const mark = await center(marks.first());
    const hide = await page.addStyleTag({ content: ".uxt-report .mk,.uxt-report .times,.uxt-report .dim::before{display:none!important}" });
    await image.scrollIntoViewIfNeeded();
    const shown = (await image.boundingBox())!, png = await page.screenshot({ clip: shown });
    await hide.evaluate((e) => (e as Element).remove());
    const button = await reader.evaluate(async (data) => {
      const picture = await createImageBitmap(await (await fetch(data)).blob()), canvas = new OffscreenCanvas(picture.width, picture.height), context = canvas.getContext("2d")!;
      context.drawImage(picture, 0, 0);
      const { data: px } = context.getImageData(0, 0, picture.width, picture.height);
      let left = Infinity, top = Infinity, right = -1, bottom = -1;
      for (let i = 0; i < px.length; i += 4) if (px[i]! < 60 && px[i + 2]! > 130) {
        const x = (i / 4) % picture.width, y = Math.floor(i / 4 / picture.width);
        left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
      return { x: (left + right + 1) / 2, y: (top + bottom + 1) / 2 };
    }, `data:image/png;base64,${png.toString("base64")}`);
    expect(Math.hypot(button.x - (mark.x - box.x), button.y - (mark.y - box.y)), `顯示寬 ${width}`).toBeLessThanOrEqual(2);
  }
});

test("捲動後的畫面自成一組，小數與邊緣座標都在正確位置", async ({ page }) => {
  await open(page, cases.scrolled());
  await tab(page, "點擊圖");
  await page.getByRole("button", { name: /往下捲 600 px/ }).click();
  const marks = page.locator("[data-mark=click]");
  await expect(marks).toHaveCount(3);
  const box = (await page.locator("figure.shot img").boundingBox())!;
  for (const [i, p] of cases.SCROLLED.entries()) {
    const c = await center(marks.nth(i));
    expect(Math.abs(c.x - box.x - p.x * box.width / 1280)).toBeLessThanOrEqual(2);
    expect(Math.abs(c.y - box.y - p.y * box.height / 800)).toBeLessThanOrEqual(2);
  }
});

test("密度：有點擊才畫，最濃處在點擊位置；零點擊、沒選與零資料各有說明", async ({ page }) => {
  await open(page, cases.example("run_full"));
  await tab(page, "Agent 點擊密度");
  const canvas = page.locator("canvas.heat"), screens = page.getByRole("group", { name: "選擇畫面" });
  await screens.getByRole("button", { name: /親子活動/ }).click();
  await expect(page.getByRole("heading", { name: "Agent 點擊密度・親子活動" })).toBeVisible();
  await expect(page.getByText("最密集處：11；")).toBeVisible();
  const peak = await canvas.evaluate((e: HTMLCanvasElement) => {
    const { data } = e.getContext("2d")!.getImageData(0, 0, e.width, e.height);
    let best = 0, alpha = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]! > alpha) { alpha = data[i]!; best = (i - 3) / 4; }
    return { x: ((best % e.width) + 0.5) * 1280 / e.width, y: (Math.floor(best / e.width) + 0.5) * 800 / e.height };
  });
  expect(Math.hypot(peak.x - 640, peak.y - 524)).toBeLessThanOrEqual(4);

  await screens.getByRole("button", { name: /確認預約/ }).click();
  await expect(page.getByText("這個畫面沒有任何點擊")).toBeVisible();
  await expect(canvas).toHaveCount(0);

  for (const chip of await page.getByRole("group", { name: "篩選任務" }).getByRole("button").all()) await chip.click();
  await expect(page.getByText("請至少選一位人設和一個任務。")).toBeVisible();
  await page.getByRole("button", { name: "全部選取" }).click();
  await expect(page.getByText("目前篩選共 31 次點擊・6 位人設・2 個任務")).toBeVisible();
});

test("篩選後的次數、人設與標記一致，切換分頁仍保留", async ({ page }) => {
  await open(page, cases.example("run_full"));
  await tab(page, "點擊圖");
  const personas = page.getByRole("group", { name: "篩選人設" }).getByRole("button");
  for (let i = 1; i < 6; i++) await personas.nth(i).click();
  await page.getByRole("group", { name: "選擇畫面" }).getByRole("button", { name: /親子活動/ }).click();
  await expect(page.getByText("3 次點擊・1 位人設（示意人設一）・1 個任務（預約活動）")).toBeVisible();
  await expect(page.locator("[data-mark=click]")).toHaveCount(3);
  await tab(page, "Agent 點擊密度");
  await expect(page.getByText("最密集處：3；")).toBeVisible();
});

test("問題 → 證據 → 操作路徑，返回時焦點回到原本的按鈕", async ({ page }) => {
  await open(page, cases.example("run_full"));
  const opener = page.getByRole("button", { name: /^看證據\s*：預約按鈕按下後沒有反應/ });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "預約按鈕按下後沒有反應" })).toBeFocused();
  await expect(page.getByRole("heading", { name: "可能的原因 推測" })).toBeVisible();
  await expect(page.locator("figure[data-evidence=evd_full-005] [data-mark=click]")).toHaveCount(1);
  await expect(page.locator("figure[data-evidence=evd_full-006] [data-mark=click]")).toHaveCount(0);
  await page.getByRole("button", { name: /^操作路徑\s*：示意人設一・預約活動/ }).click();
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByText("第 2 步，共 5 步")).toBeVisible();
  await page.getByRole("button", { name: "回上一頁" }).click();
  await page.getByRole("button", { name: "回摘要" }).click();
  await expect(opener).toBeFocused();
});

test("沒有執行、執行錯誤與零資料的畫面", async ({ page }) => {
  await open(page, cases.example("run_full"));
  await page.getByRole("button", { name: /示意人設六・查開放時間/ }).click();
  await expect(page.getByText("測試瀏覽器意外關閉").first()).toBeVisible();
  await open(page, cases.nothingRun());
  await page.getByRole("button", { name: /示意人設六・查開放時間/ }).click();
  await expect(page.getByText("這個任務沒有執行，所以沒有操作紀錄。")).toBeVisible();
  await page.getByRole("button", { name: "回摘要" }).click();
  await tab(page, "點擊圖");
  await expect(page.getByText("這個範圍沒有保存的畫面")).toBeVisible();
});

test("圖片讀不到時說明原因，不畫任何標記或熱度", async ({ page }) => {
  await open(page, cases.example("run_full"), { images: false });
  for (const name of ["點擊圖", "Agent 點擊密度"]) {
    await tab(page, name);
    await expect(page.getByText("畫面證據無法讀取")).toBeVisible();
    await expect(page.getByText("請先把下載的 ZIP 完整解壓縮")).toBeVisible();
    await expect(page.locator("[data-mark], canvas, .pin")).toHaveCount(0);
  }
});

test("資料裡的 HTML 只顯示成文字，不會執行也不會撐破版面", async ({ page }) => {
  const { problems, external } = await open(page, cases.injected());
  const check = async () => {
    expect(await page.evaluate(() => [(window as any).pwned, document.querySelectorAll(".uxt-report script, .uxt-report img[onerror], .uxt-report b b").length])).toEqual([undefined, 0]);
    expect(await overflow(page)).toEqual([]);
  };
  await expect(page.getByText("window.pwned=1").first()).toBeVisible();
  for (const name of ["點擊圖", "Agent 點擊密度", "測試設定", "摘要"]) { await tab(page, name); await check(); }
  await page.getByRole("button", { name: /^看證據/ }).first().click();
  await check();
  await page.getByRole("button", { name: /^操作路徑/ }).first().click();
  await check();
  expect(problems).toEqual([]);
  expect(external).toEqual([]);
});
