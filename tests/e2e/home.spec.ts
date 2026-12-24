// 不攔截請求：網頁接上真正的本機服務。
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { FIXTURE_MARK } from "../fixtures/web/contract.ts";
import { checkLayout, watch } from "./helpers.ts";

test("首頁：顯示真實狀態、無破版、無錯誤、無外部請求", async ({ page }) => {
  const seen = watch(page);
  await page.goto("/");
  const settings = await (await page.request.get("/api/v1/settings")).json();
  const main = page.getByRole("main");
  await expect(main.getByText(settings.modelId)).toBeVisible();
  await expect(main.getByText("尚未設定", { exact: true })).toBeVisible();
  await expect(main.getByText("還沒有專案")).toBeVisible();
  await expect(main.getByRole("link", { name: "新增專案" })).toHaveAttribute("href", "/projects/new");
  await checkLayout(page, "projects");
  expect(seen).toMatchObject({ problems: [], failedLoads: [], external: [] });
});

test("後端中途停止：說明原因，恢復後可再試一次", async ({ page }) => {
  await page.route("**/api/v1/settings", (route) => route.abort("connectionrefused"));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("無法連線到本機服務");
  await checkLayout(page, "projects-offline");
  await page.unroute("**/api/v1/settings");
  await page.getByRole("button", { name: "再試一次" }).click();
  await expect(page.getByRole("main").getByText("尚未設定", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("離線報告程式可以用一般（非模組）方式載入", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent('<div id="report"></div>');
  await page.addScriptTag({ content: readFileSync("dist/report/report.js", "utf8") });
  await expect(page.locator("#report")).toContainText("尚未開放");
  expect(errors).toEqual([]);
});

test("產品執行檔沒有測試資料", () => {
  const files = readdirSync("dist", { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(`${f.parentPath}/${f.name}`, "utf8"));
  expect(files.join("")).toContain("連接你的 Claude 帳號"); // 確定真的讀到正式網頁
  for (const mark of [FIXTURE_MARK, "run_stopped", "prj_demo", "cred_", "示意人設", "library.example"]) expect(files.filter((text) => text.includes(mark)), mark).toEqual([]);
});
