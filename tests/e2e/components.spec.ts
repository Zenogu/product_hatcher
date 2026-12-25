import { expect, test } from "@playwright/test";
import { bundle } from "../fixtures/web/bundle.ts";
import { checkLayout, watch } from "./helpers.ts";

let files: Awaited<ReturnType<typeof bundle>>;
test.beforeAll(async () => { files = await bundle("./gallery.jsx"); });
test.beforeEach(async ({ page }) => {
  const html = '<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/gallery.css"><div id="root"></div><script src="/gallery.js"></script>';
  await page.route("**/gallery*", (route) => {
    const file = new URL(route.request().url()).pathname;
    return file.endsWith(".js") ? route.fulfill({ contentType: "text/javascript", body: files.js }) : file.endsWith(".css") ? route.fulfill({ contentType: "text/css", body: files.css }) : route.fulfill({ contentType: "text/html", body: html });
  });
  await page.goto("/gallery");
});

test("還沒有頁面使用的元件：三種寬度無破版、重疊與錯誤", async ({ page }) => {
  const seen = watch(page);
  await page.reload();
  await expect(page.getByRole("region", { name: "等你決定 用這 6 位人設？" })).toBeVisible();
  // 已完成而且流程允許的才是連結：任務還沒輪到，所以不是連結。
  await expect(page.locator(".nav li a")).toHaveText(["專案總覽", "網址與簡介", "受測人設", "執行測試"]);
  await expect(page.locator(".steps .done")).toHaveText("網址與簡介（已完成）");
  await checkLayout(page, "components");
  await page.setViewportSize({ width: 1280, height: 2200 });
  if (process.env.UXT_SHOTS) await page.screenshot({ path: `${process.env.UXT_SHOTS}/components-full.png`, animations: "disabled" });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "開啟長對話框" }).click();
  await checkLayout(page, "components-long-dialog");
  expect(seen).toMatchObject({ problems: [], external: [] });
});

test("長對話框在內部捲動，標題與按鈕保持可見", async ({ page }) => {
  await page.getByRole("button", { name: "開啟長對話框" }).click();
  await expect(page.getByLabel("欄位 1", { exact: true })).toBeFocused();
  await page.getByLabel("欄位 14").focus();
  await expect(page.getByLabel("欄位 14")).toBeInViewport();
  await expect(page.getByRole("heading", { name: "長對話框" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "儲存" })).toBeInViewport({ ratio: 1 });
});

test("單選可用方向鍵切換；停用按鈕說明原因；欄位錯誤連到說明", async ({ page }) => {
  await page.getByRole("radio", { name: "低" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "中" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "中" })).toBeFocused();
  await expect(page.getByRole("button", { name: "檢查網址" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "檢查網址" })).toHaveAccessibleDescription("標示紅框的欄位要先修正");
  await expect(page.getByLabel("網址", { exact: false }).first()).toHaveAccessibleDescription("網址要以 http:// 或 https:// 開頭。");
});

test("減少動態效果時，轉圈停止", async ({ page }) => {
  const animation = () => page.locator(".spinner svg").evaluate((e) => getComputedStyle(e).animationName);
  expect(await animation()).toBe("spin");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animation()).toBe("none");
});
