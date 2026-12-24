import { expect, test } from "@playwright/test";
import { ok, mockApi } from "../fixtures/web/mock-api.ts";
import { SETTINGS } from "../fixtures/web/contract.ts";
import { checkLayout, watch } from "./helpers.ts";

test.describe.configure({ mode: "parallel" });

test("新專案與指定某一輪的網址", async ({ page }) => {
  await page.goto("/projects/new");
  await expect(page.locator(".nav-project")).toContainText("新專案");
  await expect(page.locator("[aria-current=step]")).toHaveText("網址與簡介");
  await page.goto("/projects/prj_demo/run/run_a");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("執行測試");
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
  await page.goto("/projects/prj_demo/run");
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
  await expect(title).toHaveText("執行測試");
  await page.goForward();
  await expect(title).toHaveText("連接你的 Claude 帳號");
});

test("按住 Ctrl 點連結會開新分頁，原頁不變", async ({ page, context }) => {
  await page.goto("/projects/new");
  const [opened] = await Promise.all([context.waitForEvent("page"), page.getByRole("link", { name: "Claude 設定" }).click({ modifiers: ["Control"] })]);
  await expect(opened).toHaveURL("/settings");
  await expect(page).toHaveURL("/projects/new");
});
