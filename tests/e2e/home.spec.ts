import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
  test(`首頁 ${viewport.width}px：顯示真實狀態、無破版、無錯誤、無外部請求`, async ({ page, baseURL }) => {
    const problems: string[] = [], external: string[] = [];
    page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("request", (r) => { if (!r.url().startsWith(`${baseURL}/`) && !r.url().startsWith("data:")) external.push(r.url()); });
    await page.setViewportSize(viewport);
    await page.goto("/");

    const settings = await (await page.request.get("/api/v1/settings")).json();
    const main = page.getByRole("main");
    await expect(main.getByText("已連線")).toBeVisible();
    await expect(main.getByText(settings.modelId)).toBeVisible();
    await expect(main.getByText("尚未設定")).toBeVisible();
    await expect(page.getByRole("navigation").getByText("尚未開放")).toHaveCount(8);

    // 沒有水平捲動，也沒有文字被自己的方塊裁掉或擠出去。
    const overflow = await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("body *")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline").map((e) => `${e.tagName}.${e.className}`));
    expect(overflow).toEqual([]);
    expect(problems).toEqual([]);
    expect(external).toEqual([]);
  });
}

test("讀不到狀態時說明原因，並可再試一次", async ({ page }) => {
  await page.route("**/api/v1/settings", (route) => route.abort());
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("無法連線到本機服務");
  await page.unroute("**/api/v1/settings");
  await page.getByRole("button", { name: "再試一次" }).click();
  await expect(page.getByText("已連線")).toBeVisible();
});

test("離線報告程式可以用一般（非模組）方式載入", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent('<div id="report"></div>');
  await page.addScriptTag({ content: readFileSync("dist/report/report.js", "utf8") });
  await expect(page.locator("#report")).toContainText("尚未開放");
  expect(errors).toEqual([]);
});
