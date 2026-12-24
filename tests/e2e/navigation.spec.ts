import { expect, test } from "@playwright/test";
import { PROJECT_PAGES } from "../../src/web/routes.ts";
import { ok, mockApi } from "../fixtures/web/mock-api.ts";
import { SETTINGS } from "../fixtures/web/contract.ts";
import { checkLayout, watch } from "./helpers.ts";

test.describe.configure({ mode: "parallel" });

const STEP: Record<string, string | null> = { overview: null, site: "網址與簡介", personas: "受測人設", tasks: "測試任務", run: "執行測試", report: "查看報告", change: "修改介面（選用）" };

for (const [page_, title] of Object.entries(PROJECT_PAGES)) {
  test(`直接開啟「${title}」：步驟與選單正確，標示尚未開放`, async ({ page }) => {
    const seen = watch(page), api = await mockApi(page, {});
    const path = page_ === "overview" ? "/projects/prj_demo" : `/projects/prj_demo/${page_}`;
    await page.goto(path);
    for (const again of [false, true]) {
      if (again) await page.reload();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
      await expect(page).toHaveTitle(`${title}｜ProdVigator`);
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("main")).toContainText("這一頁還在開發中");
      await expect(page.locator(".nav li [aria-current=page]")).toContainText(title);
      await expect(page.locator(".nav li a")).toHaveCount(0);
      await expect(page.locator(".nav .closed")).toHaveCount(8);
      const step = page.locator("[aria-current=step]");
      if (STEP[page_]) await expect(step).toHaveText(STEP[page_]!); else await expect(step).toHaveCount(0);
      await expect(page.locator(".steps .done")).toHaveCount(0); // 沒有資料就不假裝已完成
    }
    await checkLayout(page, `not-open-${page_}`);
    expect(seen).toMatchObject({ problems: [], failedLoads: [], external: [] });
    expect(api.calls).toEqual([]);
  });
}

test("新專案與指定某一輪的網址", async ({ page }) => {
  await page.goto("/projects/new");
  await expect(page.locator(".nav-project")).toContainText("新專案");
  await expect(page.locator("[aria-current=step]")).toHaveText("網址與簡介");
  await page.goto("/projects/prj_demo/report/run_a");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("測試報告");
});

test("不認得的網址有清楚說明，並可回到所有專案", async ({ page }) => {
  await mockApi(page, { getSettings: () => ok(SETTINGS.none) });
  await page.goto("/projects/prj_demo/unknown");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("找不到這個頁面");
  await checkLayout(page, "not-found");
  await page.getByRole("link", { name: "回到所有專案" }).click();
  await expect(page).toHaveURL("/");
});

test("上一頁、下一頁、重新整理；換頁後焦點移到新標題", async ({ page }) => {
  await mockApi(page, { getSettings: () => ok(SETTINGS.none) });
  const title = page.getByRole("heading", { level: 1 });
  await page.goto("/projects/prj_demo/tasks");
  await page.getByRole("link", { name: "Claude 設定" }).click();
  await expect(page).toHaveURL("/settings");
  await expect(title).toBeFocused();
  await page.getByRole("link", { name: "之後再設定" }).click();
  await expect(title).toHaveText("所有專案");
  await page.goBack();
  await expect(title).toHaveText("連接你的 Claude 帳號");
  await page.reload();
  await expect(title).toHaveText("連接你的 Claude 帳號");
  await page.goBack();
  await expect(title).toHaveText("測試任務");
  await page.goForward();
  await expect(title).toHaveText("連接你的 Claude 帳號");
});

test("按住 Ctrl 點連結會開新分頁，原頁不變", async ({ page, context }) => {
  await page.goto("/projects/prj_demo/tasks");
  const [opened] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "Claude 設定" }).click({ modifiers: ["Control"] })]);
  await expect(opened).toHaveURL("/settings");
  await expect(page).toHaveURL("/projects/prj_demo/tasks");
});
