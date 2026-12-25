import { expect, test, type Page } from "@playwright/test";
import type { Credential, Settings } from "../../src/shared/generated/api.schema.d.ts";
import { contractError, credential, FIXTURE_MARK, SETTINGS } from "../fixtures/web/contract.ts";
import { mockApi, ok, type Handlers } from "../fixtures/web/mock-api.ts";
import { checkLayout, watch } from "./helpers.ts";

test.describe.configure({ mode: "parallel" });

const KEY = "FAKE-KEY-MARKER-0000000000", USER = "FAKE-USER-MARKER", PASSWORD = "FAKE-PASSWORD-MARKER";
const SECRETS = [KEY, USER, PASSWORD];
const keyField = (page: Page) => page.getByLabel("API 金鑰");
const save = (page: Page) => page.getByRole("button", { name: /驗證/ });
const dialog = (page: Page) => page.getByRole("dialog");

/** 會記住狀態的假後端，讓重新整理後的結果也正確。 */
async function open(page: Page, { settings = SETTINGS.none, accounts = [] as Credential[], path = "/settings", ...handlers }: { settings?: Settings; accounts?: Credential[]; path?: string } & { handlers?: Handlers } = {}) {
  const state = { settings, accounts };
  const api = await mockApi(page, {
    getSettings: () => ok(state.settings), listCredentials: () => ok({ items: state.accounts }), listProjects: () => ok({ items: [] }),
    setApiKey: () => ok((state.settings = SETTINGS.saved)), deleteApiKey: () => ok((state.settings = SETTINGS.none)),
    createCredential: ({ label }: { label: string }) => { const made = { credentialRef: `cred_${state.accounts.length + 1}`, label }; state.accounts = [...state.accounts, made]; return ok(made, 201); },
    deleteCredential: () => { state.accounts = state.accounts.slice(1); return ok(undefined, 204); },
    ...handlers.handlers,
  });
  await page.goto(path);
  return { api, state };
}

/** 找出機密留在哪裡。輸入框目前的值另外檢查，因為它不在 HTML 內。 */
async function traces(page: Page, seen: ReturnType<typeof watch>, marks = SECRETS) {
  const places = await page.evaluate(async () => ({
    html: document.documentElement.outerHTML,
    fields: [...document.querySelectorAll("input, textarea")].map((e) => (e as HTMLInputElement).value).join("\n"),
    storage: JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    databases: JSON.stringify(await indexedDB.databases()),
    caches: JSON.stringify(await caches.keys()),
    history: JSON.stringify(history.state) + location.href + document.title + document.cookie,
  }));
  const all: Record<string, string> = { ...places, cookies: JSON.stringify(await page.context().cookies()), console: seen.all.join("\n") };
  return Object.keys(all).filter((place) => marks.some((mark) => all[place]!.includes(mark)));
}

test("首次設定：空白時不能送出，成功後到專案清單", async ({ page }) => {
  const seen = watch(page), { api } = await open(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("連接你的 Claude 帳號");
  await expect(page.getByRole("main")).toContainText("會送到 Claude API");
  await expect(page.getByRole("main")).toContainText("測試時的畫面截圖與畫面上的文字");
  await expect(page.getByRole("main")).toContainText("費用由你的 Claude 帳號支付");
  await expect(save(page)).toBeDisabled();
  await expect(save(page)).toHaveAccessibleDescription("請先貼上金鑰");
  await expect(keyField(page)).toHaveAttribute("type", "password");
  await checkLayout(page, "key-new");
  await keyField(page).fill(`  ${KEY} `);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("main")).toContainText("儲存時通過驗證");
  expect(api.calls.find((c) => c.id === "setApiKey")!.body).toEqual({ apiKey: KEY }); // 前後空白已去掉
  expect(api.problems).toEqual([]);
  expect(seen).toMatchObject({ problems: [], failedLoads: [], external: [] });
});

test("檢查中：欄位已清空，不能重複送出；離開後不會被拉回", async ({ page }) => {
  let finish = () => {};
  const waiting = new Promise<void>((resolve) => { finish = resolve; });
  const { api } = await open(page, { handlers: { setApiKey: async () => { await waiting; return ok(SETTINGS.saved); } } });
  await keyField(page).fill(KEY);
  await save(page).click();
  await expect(page.getByRole("status")).toContainText("正在驗證金鑰");
  await expect(page.getByRole("status")).toContainText("不會產生 AI 內容");
  await expect(keyField(page)).toHaveCount(0);
  await checkLayout(page, "key-checking");
  await page.goto("/projects/prj_demo");
  finish();
  await page.waitForTimeout(200);
  await expect(page).toHaveURL("/projects/prj_demo");
  expect(api.count("setApiKey")).toBe(1);
});

test("金鑰長度不對：不送出，清空並回到欄位", async ({ page }) => {
  const { api } = await open(page);
  await keyField(page).fill("short");
  await save(page).click();
  await expect(keyField(page)).toHaveAccessibleDescription(/金鑰長度不對/);
  await expect(keyField(page)).toBeFocused();
  await expect(keyField(page)).toHaveValue("");
  await checkLayout(page, "key-too-short");
  expect(api.count("setApiKey")).toBe(0);
});

const FAILURES = [
  { name: "key-rejected", reply: () => contractError("api_key_rejected"), title: "金鑰沒有通過驗證，尚未儲存", text: "無效或沒有權限" },
  { name: "key-offline", reply: () => contractError("model_unavailable"), title: "目前連不上 Claude，尚未儲存", text: "請檢查網路" },
  { name: "key-storage-failed", reply: () => contractError("storage_failed"), title: "金鑰尚未儲存", text: "請檢查磁碟空間與權限" },
  { name: "key-unsupported", reply: () => contractError("not_found"), title: "金鑰尚未儲存", text: "還沒有這項功能" },
  { name: "key-backend-down", reply: () => "offline" as const, title: "不確定是否已儲存", text: "無法連線到本機服務" },
];
for (const { name, reply, title, text } of FAILURES) {
  test(`金鑰失敗（${name}）：說明原因、不寫回內容，可重新驗證`, async ({ page }) => {
    const seen = watch(page);
    let fail = true;
    const { api } = await open(page, { handlers: { setApiKey: () => (fail ? reply() : ok(SETTINGS.saved)) } });
    await keyField(page).fill(KEY);
    await save(page).click();
    await expect(page.getByRole("alert")).toContainText(title);
    await expect(page.getByRole("alert")).toContainText(text);
    await expect(page.getByRole("main")).not.toContainText(/api_key|model_|not_found|storage_failed|offline|unsupported/);
    await expect(keyField(page)).toHaveValue("");
    await expect(keyField(page)).toBeFocused();
    await checkLayout(page, name);
    expect(await traces(page, seen)).toEqual([]);
    fail = false;
    await keyField(page).fill(KEY);
    await page.getByRole("button", { name: "重新驗證" }).click();
    await expect(page).toHaveURL("/");
    expect(api.problems).toEqual([]);
    expect(seen).toMatchObject({ problems: [], external: [] });
    expect(seen.failedLoads).toHaveLength(1); // 只有故意製造的那一次失敗
  });
}

test("已設定：重新整理後仍正確，可更換金鑰並按上一頁返回", async ({ page }) => {
  const seen = watch(page);
  const { api } = await open(page, { settings: SETTINGS.saved, accounts: [credential("a", "一般讀者"), credential("b", "館員帳號，名稱特別長用來確認換行不會把刪除按鈕擠出畫面".repeat(2))] });
  await expect(page.getByRole("main")).toContainText("儲存時通過驗證");
  await expect(page.getByRole("main")).toContainText("已加密存在這台電腦");
  await checkLayout(page, "key-saved");
  await page.getByRole("link", { name: "更換金鑰" }).click();
  await expect(page).toHaveURL("/settings/key");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await checkLayout(page, "key-replace");
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Claude 設定");
  await page.goForward();
  await keyField(page).fill(KEY);
  await save(page).click();
  await expect(page).toHaveURL("/settings");
  await page.reload();
  await expect(page.getByRole("main")).toContainText("儲存時通過驗證");
  expect(api.problems).toEqual([]);
  expect(seen).toMatchObject({ problems: [], failedLoads: [], external: [] });
});

test("來自電腦環境：不能更換或移除，直接開更換網址也一樣", async ({ page }) => {
  for (const path of ["/settings", "/settings/key"]) {
    await page.unrouteAll();
    await open(page, { settings: SETTINGS.environment, path });
    await expect(page.getByRole("button", { name: "移除金鑰" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "更換金鑰" })).toBeDisabled();
    await expect(keyField(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toContainText("這台電腦的環境設定");
    await expect(page.getByRole("main")).toContainText("測試瀏覽器還沒準備好");
  }
  await checkLayout(page, "key-env");
});

test("移除金鑰：鍵盤操作、焦點、取消與確認", async ({ page }) => {
  const seen = watch(page), { api } = await open(page, { settings: SETTINGS.saved });
  const remove = page.getByRole("main").getByRole("button", { name: "移除金鑰" });
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveAccessibleName("要移除這組金鑰嗎？");
  await expect(dialog(page).getByRole("button", { name: "取消" })).toBeFocused();
  await checkLayout(page, "key-delete");
  // Tab 在對話框內循環，兩個方向都不會跑出去。
  for (const key of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.closest("dialog") !== null)).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(remove).toBeFocused();
  expect(api.count("deleteApiKey")).toBe(0);

  await page.keyboard.press("Enter");
  await dialog(page).getByRole("button", { name: "移除金鑰" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("連接你的 Claude 帳號");
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(page.getByRole("status")).toContainText("金鑰已從這台電腦移除");
  expect(api.problems).toEqual([]);
  expect(seen).toMatchObject({ problems: [], failedLoads: [], external: [] });
});

test("移除失敗：留在對話框說明，沒有假裝成功", async ({ page }) => {
  await open(page, { settings: SETTINGS.saved, handlers: { deleteApiKey: () => contractError("storage_failed") } });
  await page.getByRole("button", { name: "移除金鑰" }).click();
  await dialog(page).getByRole("button", { name: "移除金鑰" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("金鑰沒有移除");
  await checkLayout(page, "key-delete-failed");
  await dialog(page).getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("main")).toContainText("儲存時通過驗證");
});

test("新增測試帳號：必填、送出中不可關閉、完成後焦點回到按鈕", async ({ page }) => {
  const seen = watch(page);
  let finish = () => {};
  const waiting = new Promise<void>((resolve) => { finish = resolve; });
  const label = `讀者帳號（${FIXTURE_MARK}）`;
  const { api } = await open(page, { settings: SETTINGS.saved, handlers: { createCredential: async () => { await waiting; return ok({ credentialRef: "cred_new", label }, 201); } } });
  await expect(page.getByRole("main")).toContainText("還沒有測試帳號");
  const add = page.getByRole("button", { name: "新增測試帳號" });
  await add.click();
  await expect(dialog(page).getByLabel("名稱")).toBeFocused();
  await checkLayout(page, "account-new");
  await page.keyboard.press("Enter");
  await expect(dialog(page).locator("[aria-invalid=true]")).toHaveCount(3);
  await expect(dialog(page).getByLabel("名稱")).toBeFocused();
  await checkLayout(page, "account-invalid");
  await dialog(page).getByLabel("名稱").fill(label);
  await dialog(page).getByLabel("帳號", { exact: true }).fill(USER);
  await dialog(page).getByLabel("密碼").fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("button", { name: "儲存中" })).toBeVisible();
  await expect(dialog(page).getByLabel("密碼")).toHaveValue("");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeVisible();
  finish();
  await expect(dialog(page)).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(page.getByRole("status")).toContainText(`已新增「${label}」`);
  await expect(page.getByRole("listitem").filter({ hasText: label })).toBeVisible();
  expect(api.calls.filter((c) => c.id === "createCredential").map((c) => c.body)).toEqual([{ label, username: USER, password: PASSWORD }]);
  expect(await traces(page, seen)).toEqual([]);
  expect(seen).toMatchObject({ problems: [], failedLoads: [], external: [] });
});

test("新增測試帳號失敗：保留名稱與帳號，只清除密碼", async ({ page }) => {
  await open(page, { settings: SETTINGS.saved, handlers: { createCredential: () => contractError("storage_failed") } });
  await page.getByRole("button", { name: "新增測試帳號" }).click();
  await dialog(page).getByLabel("名稱").fill("讀者帳號");
  await dialog(page).getByLabel("帳號", { exact: true }).fill(USER);
  await dialog(page).getByLabel("密碼").fill(PASSWORD);
  await dialog(page).getByRole("button", { name: "儲存" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("測試帳號尚未儲存");
  await expect(dialog(page).getByLabel("名稱")).toHaveValue("讀者帳號");
  await expect(dialog(page).getByLabel("帳號", { exact: true })).toHaveValue(USER);
  await expect(dialog(page).getByLabel("密碼")).toHaveValue("");
  await checkLayout(page, "account-failed");
});

test("刪除測試帳號：確認後才刪除，焦點移到新增按鈕；已不存在時重新讀取", async ({ page }) => {
  const first = credential("a", "一般讀者"), second = credential("b", "館員");
  let gone = false;
  const { api, state } = await open(page, { settings: SETTINGS.saved, accounts: [first, second], handlers: { deleteCredential: () => { state.accounts = state.accounts.slice(1); return gone ? contractError("not_found") : ok(undefined, 204); } } });
  await page.getByRole("button", { name: `刪除 ${first.label}` }).click();
  await expect(dialog(page)).toHaveAccessibleName(`要刪除「${first.label}」嗎？`);
  await checkLayout(page, "account-delete");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: `刪除 ${first.label}` })).toBeFocused();
  expect(api.count("deleteCredential")).toBe(0);
  await page.keyboard.press("Enter");
  await dialog(page).getByRole("button", { name: "刪除" }).click();
  await expect(page.getByRole("status")).toContainText(`已刪除「${first.label}」`);
  await expect(page.getByRole("button", { name: "新增測試帳號" })).toBeFocused();
  gone = true;
  await page.getByRole("button", { name: `刪除 ${second.label}` }).click();
  await dialog(page).getByRole("button", { name: "刪除" }).click();
  await expect(page.getByRole("status")).toContainText("先前已經不在");
  await expect(page.getByRole("main")).toContainText("還沒有測試帳號");
  expect(api.problems).toEqual([]);
});

test("讀不到設定、讀不到帳號清單、端點不存在：各自說明", async ({ page }) => {
  let settings: () => ReturnType<typeof ok> | "offline" = () => "offline";
  await open(page, { handlers: { getSettings: () => settings(), listCredentials: () => contractError("not_found") } });
  await expect(page.getByRole("alert")).toContainText("無法連線到本機服務");
  await checkLayout(page, "settings-backend-down");
  settings = () => ok(SETTINGS.saved);
  await page.getByRole("button", { name: "再試一次" }).click();
  await expect(page.getByRole("main")).toContainText("儲存時通過驗證"); // 清單壞掉不影響金鑰狀態
  await expect(page.getByRole("alert")).toContainText("還沒有這項功能");
  await expect(page.getByRole("button", { name: "再試一次" })).toHaveCount(0); // 不可重試就不顯示
  await expect(page.getByRole("button", { name: "新增測試帳號" })).toBeDisabled();
  await checkLayout(page, "account-list-failed");
});

test("機密不留痕：輸入中、送出後、重新整理後都檢查", async ({ page }) => {
  const seen = watch(page);
  // 先確定檢查方法真的抓得到。
  await open(page);
  await page.evaluate((mark) => { localStorage.setItem("x", mark); document.body.dataset.x = mark; console.log(mark); }, KEY);
  expect((await traces(page, seen)).sort()).toEqual(["console", "html", "storage"]);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  seen.all.length = 0;

  await keyField(page).pressSequentially(KEY);
  expect(await traces(page, seen)).toEqual(["fields"]); // 輸入中只在欄位裡，不在 HTML
  await save(page).click();
  await expect(page).toHaveURL("/");
  expect(await traces(page, seen)).toEqual([]);
  await page.getByRole("link", { name: "Claude 設定" }).click();
  await page.getByRole("button", { name: "新增測試帳號" }).click();
  await dialog(page).getByLabel("名稱").fill("讀者帳號");
  await dialog(page).getByLabel("帳號", { exact: true }).fill(USER);
  await dialog(page).getByLabel("密碼").fill(PASSWORD);
  expect(await traces(page, seen)).toEqual(["fields"]);
  await dialog(page).getByRole("button", { name: "儲存" }).click();
  await expect(page.getByRole("status")).toContainText("已新增");
  expect(await traces(page, seen)).toEqual([]);
  await page.reload();
  await expect(page.getByRole("main")).toContainText("讀者帳號");
  expect(await traces(page, seen)).toEqual([]);
  await page.goBack();
  expect(await traces(page, seen)).toEqual([]);
});
