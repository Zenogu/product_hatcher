// 真正的前後端流程：只有 Claude 是本機假伺服器。第一段用真正的測試瀏覽器開啟示範站。
import { expect, test, type Page } from "@playwright/test";
import { startDemoSite, type DemoSite } from "../../demo-site/server.ts";
import { startPrepApp } from "../fixtures/web/prep-app.ts";
import { checkLayout, watch } from "./helpers.ts";

test.use({ actionTimeout: 15_000 }); // 找不到元素時早點失敗，不等到整個測試逾時
type App = Awaited<ReturnType<typeof startPrepApp>>;
/** 真的開啟網頁：電腦忙碌時一次可能要 45 秒。 */
const SLOW = 120_000;
const main = (page: Page) => page.getByRole("main"), decision = (page: Page) => page.locator(".decision");
async function create(page: Page, app: App, url: string, name = "") {
  await page.goto(`${app.url}/projects/new`);
  await page.getByRole("textbox", { name: /^網址/ }).fill(url);
  if (name) await page.getByRole("textbox", { name: /^專案名稱/ }).fill(name);
  await page.getByRole("textbox", { name: /^簡介/ }).fill("社區圖書館網站，主要給附近居民查開放時間與活動。");
  await page.getByRole("button", { name: "檢查網址" }).click();
}

test.describe("示範站與真正的測試瀏覽器", () => {
  let app: App, site: DemoSite;
  test.beforeAll(async () => { [app, site] = await Promise.all([startPrepApp({ realBrowser: true }), startDemoSite()]); });
  test.afterAll(async () => { await Promise.all([app?.close(), site?.close()]); });

  test("建立專案 → 檢查網址 → 確認人設 → 補上帳號 → 確認任務", async ({ page }) => {
    test.setTimeout(400_000);
    const seen = watch(page);
    await create(page, app, site.url("F01"), "圖書館");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("網址檢查結果", { timeout: SLOW });
    await expect(main(page).getByText("可以開啟", { exact: true })).toBeVisible();
    const shot = page.getByRole("img", { name: /第一個畫面/ });
    await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1280);
    await checkLayout(page, "real-access-ok");

    await page.getByRole("button", { name: "產生人設" }).click();
    await expect(page.getByRole("article")).toHaveCount(6, { timeout: SLOW });
    await page.getByRole("button", { name: /^編輯 / }).first().click();
    await page.getByRole("dialog").getByLabel("名稱").fill("第一次來的居民");
    await page.getByRole("dialog").getByRole("button", { name: "儲存" }).click();
    await expect(page.getByRole("heading", { name: "第一次來的居民" })).toBeVisible();
    await checkLayout(page, "real-persona-draft");

    await page.getByRole("button", { name: "確認並產生任務" }).click();
    await expect(main(page)).toContainText("還沒有選測試帳號", { timeout: SLOW });
    await expect(decision(page).getByRole("button", { name: "確認說明書" })).toBeDisabled();

    // 新增帳號會改變專案：人設要再確認，任務沿用。
    await page.getByRole("button", { name: "新增測試帳號" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("名稱").fill("一般讀者");
    await dialog.getByLabel("帳號", { exact: true }).fill("demo-reader");
    await dialog.getByLabel("密碼", { exact: true }).fill("FAKE-flow-password");
    await dialog.getByLabel("說明").fill("查借閱紀錄前要登入");
    await dialog.getByRole("button", { name: "儲存" }).click();
    await decision(page).getByRole("link", { name: "前往受測人設" }).click();
    await page.getByRole("button", { name: "確認人設" }).click();
    await expect(page).toHaveURL(/\/tasks$/);
    await page.getByRole("button", { name: "沿用這些任務" }).click();
    await page.getByRole("button", { name: "選擇測試帳號" }).click();
    await dialog.getByLabel("測試帳號").selectOption({ label: "一般讀者" });
    await dialog.getByRole("button", { name: "儲存" }).click();
    await page.getByRole("button", { name: "上移 查借閱紀錄" }).click();
    await expect(page.getByRole("status").filter({ hasText: "已移到第 2 個" })).toBeVisible();
    await checkLayout(page, "real-task-draft");
    await page.getByRole("button", { name: "確認說明書" }).click();
    await expect(decision(page).getByRole("button", { name: "開始測試" })).toBeDisabled();
    await page.reload();
    await expect(page.locator(".tag").filter({ hasText: "已確認" }).first()).toBeVisible();
    await checkLayout(page, "real-task-confirmed");

    expect(seen).toMatchObject({ problems: [], external: [] });
    expect(seen.all.join("\n")).not.toContain("FAKE-flow-password");
  });

  test("起始頁要登入、網站斷線：照實說明原因", async ({ page }) => {
    test.setTimeout(300_000);
    await create(page, app, site.url("F03", "login.html"));
    await expect(main(page)).toContainText("起始頁需要登入，目前無法產生人設", { timeout: SLOW });
    await checkLayout(page, "real-access-login");
    site.setFaults(["site-disconnect"]);
    await create(page, app, site.url("F04"));
    await expect(main(page)).toContainText("打不開這個網址", { timeout: SLOW });
  });
});

test.describe("指定開頁與 Claude 的結果", () => {
  let app: App;
  test.beforeAll(async () => { app = await startPrepApp(); });
  test.beforeEach(() => app.set({ access: "reachable", claude: "ok" }));
  test.afterAll(() => app?.close());

  test("產生中重新整理：再按一次接續同一次，不會重複呼叫 Claude", async ({ page }) => {
    await create(page, app, "https://library.example/");
    await app.set({ claude: "hold" });
    const before = (await app.seen()).prompts;
    await page.getByRole("button", { name: "產生人設" }).click();
    await expect.poll(async () => (await app.seen()).prompts).toBe(before + 1);
    await page.reload();
    await page.getByRole("button", { name: "產生人設" }).click();
    await expect(main(page)).toContainText("正在設計 6 位人設");
    await app.set({ claude: "ok" });
    await expect(page.getByRole("article")).toHaveCount(6);
    expect((await app.seen()).prompts).toBe(before + 1);
  });

  test("兩個分頁同時修改：後存的看到衝突，載入後是先存的內容", async ({ page, context }) => {
    await create(page, app, "https://library.example/");
    await page.getByRole("button", { name: "產生人設" }).click();
    await expect(page.getByRole("article")).toHaveCount(6);
    const other = await context.newPage();
    await other.goto(page.url());
    for (const [tab, name] of [[other, "另一頁的修改"], [page, "這一頁的修改"]] as const) {
      await tab.getByRole("button", { name: /^編輯 / }).first().click();
      await tab.getByRole("dialog").getByLabel("名稱").fill(name);
      await tab.getByRole("dialog").getByRole("button", { name: "儲存" }).click();
      if (tab === other) await expect(tab.getByRole("heading", { name })).toBeVisible();
    }
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("在其他地方改過了");
    await page.getByRole("button", { name: "載入最新內容" }).click();
    await expect(page.getByRole("heading", { name: "另一頁的修改" })).toBeVisible();
  });

  test("額度不足、回覆不合格、產生前網址失效：都不留下半成品，修好後可繼續", async ({ page }) => {
    await create(page, app, "https://library.example/");
    await app.set({ claude: "quota" });
    await page.getByRole("button", { name: "產生人設" }).click();
    await expect(page.getByRole("alert")).toContainText("Claude 額度不足");
    await app.set({ claude: "invalid" });
    await page.getByRole("button", { name: "再試一次" }).click();
    await expect(page.getByRole("alert")).toContainText("這次沒有產生成功");
    await app.set({ claude: "ok", access: "access_denied" });
    await page.getByRole("button", { name: "再試一次" }).click();
    await expect(page).toHaveURL(/\/site$/);
    await expect(main(page)).toContainText("剛才沒有產生人設");
    await app.set({ access: "reachable" });
    await page.getByRole("button", { name: "再檢查一次" }).click();
    await page.getByRole("button", { name: "產生人設" }).click();
    await expect(page.getByRole("article")).toHaveCount(6);
  });

  test("確認後改簡介：人設與任務都要重新確認，內容保留；重新產生任務", async ({ page }) => {
    await create(page, app, "https://library.example/", "圖書館");
    await page.getByRole("button", { name: "產生人設" }).click();
    await page.getByRole("button", { name: "確認並產生任務" }).click();
    await page.getByRole("button", { name: "改成不需登入" }).click();
    await page.getByRole("button", { name: "確認說明書" }).click();
    await expect(page.getByRole("button", { name: "開始測試" })).toBeDisabled();
    // 改簡介：人設與任務都要重新確認，內容保留。
    await page.getByRole("link", { name: "網址與簡介" }).click();
    await page.getByRole("button", { name: "修改" }).click();
    await page.getByRole("textbox", { name: /^簡介/ }).fill("改過的簡介。");
    await page.getByRole("button", { name: "檢查網址" }).click();
    await page.getByRole("button", { name: "儲存並檢查網址" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("網址檢查結果");
    await expect(page.locator(".nav").getByRole("link", { name: "測試任務" })).toHaveCount(0); // 人設再確認前，選單不開放任務
    await page.goto(page.url().replace(/site$/, "tasks"));
    await expect(main(page)).toContainText("需重新確認");
    await expect(decision(page).getByRole("link", { name: "前往受測人設" })).toBeVisible();
    await decision(page).getByRole("link", { name: "前往受測人設" }).click();
    await page.getByRole("button", { name: "確認人設" }).click();
    await expect(main(page)).toContainText("這份任務是依第 1 版人設寫的");
    await page.getByRole("button", { name: "重新產生任務" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "重新產生", exact: true }).click();
    await expect(main(page)).toContainText("依第 2 版人設產生");
    await page.goto(app.url);
    await expect(page.getByRole("heading", { name: "圖書館" })).toBeVisible();
  });
});
