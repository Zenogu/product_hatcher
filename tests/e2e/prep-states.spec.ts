// 準備階段每一個畫面狀態：攔截 API、三種寬度檢查版面。真正接上後端的流程在 prep-flow.spec.ts。
import { expect, test, type Page } from "@playwright/test";
import type { PersonaSetView, Project, RunSummary, TaskSpecView } from "../../src/shared/generated/api.schema.d.ts";
import { contractError, credential, SETTINGS } from "../fixtures/web/contract.ts";
import { mockApi, ok, type Handlers } from "../fixtures/web/mock-api.ts";
import { samplePng } from "../fixtures/web/png.ts";
import { access, personas, project, review, RUNS, TASKS, tasks } from "../fixtures/web/prep-data.ts";
import { checkLayout, watch } from "./helpers.ts";

test.use({ actionTimeout: 10_000 });
test.describe.configure({ mode: "parallel" });

type Data = { project: Project; personas: PersonaSetView | null; tasks: TaskSpecView | null; runs: RunSummary[] | null };
const PNG = samplePng(640, 400), AT = "/projects/prj_demo";
const never = () => new Promise<never>(() => {});
const main = (page: Page) => page.getByRole("main");
const decision = (page: Page) => page.locator(".decision");

/** data 可以在測試途中改變，之後的讀取就會拿到新內容。 */
async function open(page: Page, path: string, change: Partial<Data>, handlers: Handlers = {}) {
  const data: Data = { project: project(), personas: null, tasks: null, runs: null, ...change }, seen = watch(page);
  const orMissing = (value: unknown) => (value ? ok(value) : contractError("not_found"));
  const api = await mockApi(page, {
    getSettings: () => ok(SETTINGS.saved), listProjects: () => ok({ items: [] }), listCredentials: () => ok({ items: [] }), getProject: () => ok(data.project), getPersonaSet: () => orMissing(data.personas), getTaskSpec: () => orMissing(data.tasks), listChanges: () => ok({ items: [] }),
    listRuns: () => orMissing(data.runs && { items: data.runs }), getAccessScreenshot: () => ({ status: 200, png: PNG }), ...handlers,
  });
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(main(page).locator(".loading")).toHaveCount(0); // 讀完資料才開始檢查
  return { data, api, seen, done: () => { expect(api.problems).toEqual([]); expect(seen).toMatchObject({ problems: [], external: [] }); } };
}
const CONFIRMED = personas({ status: "confirmed" }), DRAFT = personas(), SPEC = tasks();

// ---- 專案 ----

test("專案清單：有名稱、沒有名稱與空清單", async ({ page }) => {
  const s = await open(page, "/", {}, { listProjects: () => ok({ items: [project({ name: "圖書館改版" }), project({ projectId: "prj_two", url: "https://shop.example/a/very/long/path" })] }) });
  await expect(page.getByRole("heading", { name: "圖書館改版" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "shop.example" })).toBeVisible();
  await checkLayout(page, "projects-list");
  await page.getByRole("link", { name: "開啟 圖書館改版" }).click();
  await expect(page).toHaveURL(AT);
  s.done();
});

test("新專案：未填、錯誤、可檢查；同時處理沒有金鑰與瀏覽器未就緒", async ({ page }) => {
  const s = await open(page, "/projects/new", {}, { getSettings: () => ok({ ...SETTINGS.none, browserReady: false }) });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("要測哪個網站？");
  await expect(decision(page).getByRole("button", { name: "檢查網址" })).toBeDisabled();
  await expect(main(page)).toContainText("測試瀏覽器還沒準備好");
  await checkLayout(page, "project-new-empty");
  await page.getByRole("textbox", { name: /^網址/ }).fill("library.example");
  await page.getByRole("textbox", { name: /^簡介/ }).fill("圖書館網站");
  await expect(page.getByRole("textbox", { name: /^網址/ })).toHaveAccessibleDescription(/http:\/\//);
  await expect(decision(page)).toContainText("等你修正");
  await checkLayout(page, "project-new-invalid");
  await page.getByRole("textbox", { name: /^網址/ }).fill("https://library.example");
  await expect(decision(page).getByRole("button", { name: "檢查網址" })).toBeEnabled();
  await expect(decision(page).getByRole("link", { name: "設定金鑰" })).toBeVisible();
  await expect(page.locator(".saved")).toContainText("尚未儲存");
  await checkLayout(page, "project-new-filled-no-key");
  s.done();
});

test("新專案：建立一次、檢查後換到結果；後端指出網址不可用時標在欄位", async ({ page }) => {
  let refuse = true, finish = () => {};
  const s = await open(page, "/projects/new", { project: project({ accessCheck: null }) }, {
    createProject: () => (refuse ? contractError("validation_failed", { details: [{ path: "/url", message: "不能測試本工具自己的網址。" }] }) : ok(s.data.project, 201)),
    checkAccess: async () => { await new Promise<void>((resolve) => { finish = resolve; }); s.data.project = project(); return ok(s.data.project); },
  });
  await page.getByRole("textbox", { name: /^網址/ }).fill("http://127.0.0.1:4310/");
  await page.getByRole("textbox", { name: /^簡介/ }).fill("測試");
  await page.getByRole("button", { name: "檢查網址" }).click();
  await expect(page.getByRole("textbox", { name: /^網址/ })).toBeFocused();
  await expect(main(page)).toContainText("不能測試本工具自己的網址。");
  refuse = false;
  await page.getByRole("textbox", { name: /^網址/ }).fill("https://library.example/");
  await page.getByRole("button", { name: "檢查網址" }).click();
  await expect(page).toHaveURL(`${AT}/site`);
  await expect(main(page)).toContainText("正在開啟 library.example");
  await checkLayout(page, "project-checking");
  finish();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("網址檢查結果");
  expect(s.api.count("createProject")).toBe(2);
  expect(s.api.count("checkAccess")).toBe(1);
  s.done();
});

test("建立專案時斷線：不確定是否存好，提醒先看清單", async ({ page }) => {
  await open(page, "/projects/new", {}, { createProject: () => "offline" });
  await page.getByRole("textbox", { name: /^網址/ }).fill("https://library.example/");
  await page.getByRole("textbox", { name: /^簡介/ }).fill("測試");
  await page.getByRole("button", { name: "檢查網址" }).click();
  await expect(page.getByRole("alert")).toContainText("避免重複建立");
  await expect(page.getByRole("textbox", { name: /^簡介/ })).toHaveValue("測試");
});

test("修改已有人設的專案：先說明影響，版本衝突時不覆蓋", async ({ page }) => {
  const s = await open(page, `${AT}/site`, { personas: CONFIRMED, tasks: tasks({ status: "confirmed" }) }, { updateProject: () => contractError("version_conflict") });
  await page.getByRole("button", { name: "修改" }).click();
  await page.getByRole("textbox", { name: /^簡介/ }).fill("新的簡介");
  await page.getByRole("button", { name: "檢查網址" }).click();
  await expect(page.getByRole("dialog")).toContainText("人設與任務要重新確認");
  await checkLayout(page, "project-edit-confirm");
  await page.getByRole("button", { name: "儲存並檢查網址" }).click();
  await expect(page.getByRole("alert")).toContainText("專案資料在其他地方改過了");
  await expect(page.getByRole("textbox", { name: /^簡介/ })).toHaveValue("新的簡介");
  await checkLayout(page, "project-edit-conflict");
  expect(s.api.count("updateProject")).toBe(1);
  expect(s.api.count("checkAccess")).toBe(0);
  s.done();
});

// ---- 網址檢查結果 ----

const RESULTS = [
  ["reachable", "可以開啟", "產生人設"], ["unreachable", "打不開這個網址", "再檢查一次"], ["login_required", "起始頁需要登入，目前無法產生人設", "修改網址"],
  ["access_denied", "網站拒絕開啟", "再檢查一次"], ["human_verification_required", "網站要求真人驗證", "修改網址"],
] as const;
for (const [status, title, primary] of RESULTS) test(`網址檢查結果：${status}`, async ({ page }) => {
  const s = await open(page, `${AT}/site`, { project: project({ accessCheck: access(status) }) });
  await expect(main(page).getByText(title, { exact: true })).toBeVisible();
  await expect(decision(page).locator(".btn-primary, .primary").first()).toContainText(primary);
  await expect(page.getByRole("img", { name: /第一個畫面/ })).toHaveCount(status === "reachable" ? 1 : 0);
  await expect(page.getByRole("button", { name: "新增登入條件" })).toHaveCount(status === "reachable" ? 1 : 0);
  if (status === "login_required") await expect(main(page)).toContainText("補上測試帳號也無法繼續");
  await checkLayout(page, `access-${status}`);
  s.done();
});

test("新增登入條件：帳號存好但專案儲存失敗時，再送一次不會重複建立帳號", async ({ page }) => {
  let fail = true;
  const s = await open(page, `${AT}/site`, {}, {
    createCredential: () => ok(credential("reader", "讀者"), 201), checkAccess: () => ok(s.data.project),
    updateProject: (body: { accessConditions: Project["accessConditions"] }) => { if (fail) return contractError("storage_failed"); s.data.project = project({ version: 2, accessConditions: body.accessConditions }); return ok(s.data.project); },
  });
  await page.getByRole("button", { name: "新增登入條件" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog.getByLabel("名稱")).toBeFocused();
  await checkLayout(page, "access-login-form");
  await dialog.getByLabel("名稱").fill("讀者");
  await dialog.getByLabel("帳號", { exact: true }).fill("reader");
  await dialog.getByLabel("密碼", { exact: true }).fill("FAKE-password");
  await dialog.getByLabel("說明").fill("查借閱紀錄前要登入");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog.getByRole("alert")).toContainText("條件尚未儲存");
  await expect(dialog.getByLabel("測試帳號")).toHaveValue("cred_reader");
  expect(await page.content()).not.toContain("FAKE-password");
  fail = false;
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(main(page)).toContainText("查借閱紀錄前要登入");
  expect(s.api.count("createCredential")).toBe(1);
  s.done();
});

test("資料條件：新增、已有人設時提醒，移除要確認", async ({ page }) => {
  const s = await open(page, `${AT}/site`, { personas: DRAFT, project: project({ accessConditions: [{ kind: "other", description: "需要公司網路", credentialRef: null }] }) }, {
    checkAccess: () => ok(s.data.project), updateProject: (body: { accessConditions: Project["accessConditions"] }) => { s.data.project = project({ version: 2, accessConditions: body.accessConditions }); return ok(s.data.project); },
  });
  await page.getByRole("button", { name: "新增資料條件" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("人設與任務要重新確認");
  await dialog.getByLabel("說明").fill("帳號內已有 2 本借閱中的書");
  await checkLayout(page, "access-data-form");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(main(page)).toContainText("帳號內已有 2 本借閱中的書");
  await page.getByRole("button", { name: "移除第 1 項條件" }).click();
  await checkLayout(page, "access-condition-remove");
  await dialog.getByRole("button", { name: "移除" }).click();
  await expect(main(page)).not.toContainText("需要公司網路");
  s.done();
});

// ---- 總覽 ----

test("總覽：歷次測試、改名；找不到專案", async ({ page }) => {
  const s = await open(page, AT, { personas: CONFIRMED, tasks: tasks({ status: "confirmed" }), runs: RUNS }, { renameProject: (body: { name: string | null }) => { s.data.project = project({ name: body.name }); return ok(s.data.project); } });
  await expect(page.getByRole("table")).toBeVisible();
  await checkLayout(page, "overview");
  await page.getByRole("button", { name: "改名" }).click();
  await checkLayout(page, "project-rename");
  await page.getByRole("textbox", { name: /^專案名稱/ }).fill("新的名稱");
  await page.getByRole("button", { name: "儲存名稱" }).click();
  await expect(page.locator(".nav-project")).toContainText("新的名稱");
  await page.getByRole("button", { name: "改名" }).click();
  await page.getByRole("textbox", { name: /^專案名稱/ }).fill("  ");
  await page.getByRole("button", { name: "儲存名稱" }).click();
  await expect(page.locator(".nav-project")).toContainText("library.example");
  s.done();
});

test("專案不存在", async ({ page }) => {
  await open(page, AT, {}, { getProject: () => contractError("not_found") });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("找不到這筆資料");
  await checkLayout(page, "project-missing");
});

test("讀取中與讀不到資料", async ({ page }) => {
  let answer = () => {}, failing = true;
  await mockApi(page, { getProject: async () => { await new Promise<void>((resolve) => { answer = resolve; }); return failing ? "offline" : ok(project()); }, getPersonaSet: () => contractError("not_found"), getSettings: () => ok(SETTINGS.saved), listProjects: () => ok({ items: [] }), listCredentials: () => ok({ items: [] }), getAccessScreenshot: () => ({ status: 200, png: PNG }) });
  await page.goto(`${AT}/site`);
  await expect(main(page).getByRole("heading", { name: "讀取中" })).toBeVisible();
  await checkLayout(page, "project-loading");
  answer();
  await expect(page.getByRole("alert")).toContainText("讀不到這個專案");
  await checkLayout(page, "project-offline");
  failing = false; answer = () => {};
  await page.getByRole("button", { name: "再試一次" }).click();
  await expect(main(page).getByRole("heading", { name: "讀取中" })).toBeVisible();
  await page.waitForTimeout(50); answer();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("網址檢查結果");
});

// ---- 人設 ----

test("人設：產生中可離開再回來，完成後顯示草稿", async ({ page }) => {
  let finish = () => {};
  const s = await open(page, `${AT}/site`, {}, { generatePersonas: async () => { await new Promise<void>((resolve) => { finish = resolve; }); s.data.personas = DRAFT; return ok(DRAFT, 201); } });
  await page.getByRole("button", { name: "產生人設" }).click();
  await expect(page).toHaveURL(`${AT}/personas`);
  await expect(main(page)).toContainText("正在設計 6 位人設");
  await checkLayout(page, "persona-loading");
  await page.getByRole("link", { name: "專案總覽" }).click();
  await page.getByRole("link", { name: "受測人設" }).click();
  await expect(main(page)).toContainText("正在設計 6 位人設");
  finish();
  await expect(page.getByRole("article")).toHaveCount(6);
  await expect(decision(page).getByRole("button", { name: "確認並產生任務" })).toBeEnabled();
  await checkLayout(page, "persona-draft");
  expect(s.api.count("generatePersonas")).toBe(1);
  s.done();
});

for (const [code, title, action] of [["model_output_invalid", "這次沒有產生成功", "再試一次"], ["model_quota_exceeded", "Claude 額度不足", "再試一次"], ["api_key_rejected", "Claude 金鑰無法使用", "前往設定"], ["version_conflict", "產生期間內容改過了", "重新讀取"]] as const)
  test(`人設產生失敗：${code}`, async ({ page }) => {
    const s = await open(page, `${AT}/personas`, {}, { generatePersonas: () => contractError(code) });
    await page.getByRole("button", { name: "產生人設" }).click();
    await expect(page.getByRole("alert")).toContainText(title);
    await expect(decision(page)).toContainText(action);
    await checkLayout(page, `persona-error-${code}`);
    s.done();
  });

test("產生時起始頁變成要登入：帶到檢查結果並說明，不留在失敗頁", async ({ page }) => {
  const s = await open(page, `${AT}/personas`, {}, { generatePersonas: () => { s.data.project = project({ accessCheck: access("login_required") }); return contractError("login_required"); } });
  await page.getByRole("button", { name: "產生人設" }).click();
  await expect(page).toHaveURL(`${AT}/site`);
  await expect(main(page)).toContainText("剛才沒有產生人設");
  await expect(main(page)).toContainText("起始頁需要登入，目前無法產生人設");
  await checkLayout(page, "access-login-interrupted");
  s.done();
});

test("人設太相似：不能確認，直接編輯指出的人設；改做法沒改說明會提醒", async ({ page }) => {
  const s = await open(page, `${AT}/personas`, { personas: personas({}, ["第 1 與第 5 位的做事方式太相似，至少要有 2 項不同。"]) }, {
    savePersonas: (body: { personas: PersonaSetView["personaSet"]["personas"] }) => { s.data.personas = personas({ version: 2, personas: body.personas }); return ok(s.data.personas); },
  });
  await expect(decision(page).getByRole("button", { name: "確認並產生任務" })).toBeDisabled();
  await checkLayout(page, "persona-similar");
  await main(page).getByRole("button", { name: "編輯趕時間的上班族" }).click();
  const dialog = page.getByRole("dialog"), select = dialog.getByRole("combobox").first();
  const values = await select.locator("option").evaluateAll((items) => items.map((x) => (x as HTMLOptionElement).value));
  await select.selectOption(values.find((v) => v !== "")! === await select.inputValue() ? values[1]! : values[0]!);
  await expect(dialog).toContainText("說明還是舊的");
  await checkLayout(page, "persona-edit");
  await dialog.getByLabel("名稱").fill("");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog.getByLabel("名稱")).toBeFocused();
  await dialog.getByLabel("名稱").fill("改過的人設");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(page.getByRole("article", { name: "人設 5：改過的人設" })).toBeVisible();
  s.done();
});

test("人設版本衝突：編輯中的內容留著，關閉後唯讀，載入最新才繼續", async ({ page }) => {
  const s = await open(page, `${AT}/personas`, { personas: DRAFT }, { savePersonas: () => contractError("version_conflict") });
  await page.getByRole("button", { name: /^編輯 / }).first().click();
  await page.getByRole("dialog").getByLabel("名稱").fill("我的修改");
  await page.getByRole("dialog").getByRole("button", { name: "儲存" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("在其他地方改過了");
  await expect(page.getByRole("dialog").getByLabel("名稱")).toHaveValue("我的修改");
  await page.getByRole("dialog").getByRole("button", { name: "關閉" }).last().click();
  await expect(main(page)).toContainText("不是最新內容");
  await expect(page.getByRole("button", { name: /^編輯 / })).toHaveCount(0);
  await checkLayout(page, "persona-conflict");
  s.data.personas = personas({ version: 9 });
  await page.getByRole("button", { name: "載入最新內容" }).click();
  await expect(main(page)).toContainText("草稿・第 9 版");
  s.done();
});

test("人設已確認：修改建立新草稿；重新產生先說明會取代", async ({ page }) => {
  const s = await open(page, `${AT}/personas`, { personas: CONFIRMED, tasks: tasks({ status: "confirmed" }) }, {
    savePersonas: () => { s.data.personas = personas({ version: 2 }); s.data.tasks = tasks({ status: "needs_review" }); return ok(s.data.personas); }, generatePersonas: never,
  });
  await checkLayout(page, "persona-confirmed");
  await page.getByRole("button", { name: "修改人設" }).click();
  await checkLayout(page, "persona-reedit");
  await page.getByRole("button", { name: "建立新草稿" }).click();
  await expect(main(page)).toContainText("草稿・第 2 版");
  await expect(decision(page).getByRole("button", { name: "確認人設" })).toBeEnabled(); // 已有任務，不自動重新產生
  await page.getByRole("button", { name: "全部重新產生" }).click();
  await expect(page.getByRole("dialog")).toContainText("不能在畫面上還原");
  await checkLayout(page, "persona-regenerate");
  await page.getByRole("dialog").getByRole("button", { name: "重新產生", exact: true }).click();
  await expect(main(page)).toContainText("會保留到新版完成");
  s.done();
});

// ---- 任務 ----

test("任務：確認人設後自動產生；失敗時說明人設還在", async ({ page }) => {
  let reply = () => {};
  const s = await open(page, `${AT}/personas`, { personas: DRAFT }, {
    confirmPersonas: () => { s.data.personas = CONFIRMED; return ok(CONFIRMED); }, generateTasks: async () => { await new Promise<void>((resolve) => { reply = resolve; }); return contractError("model_unavailable"); },
  });
  await page.getByRole("button", { name: "確認並產生任務" }).click();
  await expect(page).toHaveURL(`${AT}/tasks`);
  await expect(main(page)).toContainText("正在產生測試任務");
  await checkLayout(page, "task-loading");
  reply();
  await expect(page.getByRole("alert")).toContainText("目前連不上 Claude");
  await expect(main(page)).toContainText("6 位人設都還在");
  await checkLayout(page, "task-error");
  s.done();
});

test("任務草稿：提醒、移動、焦點、新增到 5 個、刪除到 3 個", async ({ page }) => {
  let version = 1;
  const s = await open(page, `${AT}/tasks`, { personas: CONFIRMED, tasks: tasks({ reviewItems: [review("missing_condition", TASKS[1]!.taskId, "需要有一場可報名的活動。", "model"), review("leak_risk", TASKS[0]!.taskId, "目標提到了選單名稱。", "model")] }) }, {
    saveTasks: (body: { tasks: TaskSpecView["taskSpecification"]["tasks"]; resolvedReviewItemIds: string[] }) => {
      const left = s.data.tasks!.taskSpecification.reviewItems.filter((x) => !body.resolvedReviewItemIds.includes(x.reviewItemId));
      s.data.tasks = tasks({ version: ++version, tasks: body.tasks, reviewItems: left }); return ok(s.data.tasks);
    },
  });
  const names = () => main(page).locator(".card h2").allTextContents().then((all) => all.filter((x) => TASKS.some((t) => x.includes(t.name)) || x.includes("新增的任務")));
  await checkLayout(page, "task-draft");
  await expect(page.getByRole("button", { name: `上移 ${TASKS[0]!.name}` })).toBeDisabled();
  await page.getByRole("button", { name: `上移 ${TASKS[1]!.name}` }).click();
  await expect(page.getByRole("status").filter({ hasText: "已移到第 1 個" })).toBeVisible();
  expect((await names())[0]).toContain(TASKS[1]!.name);
  await expect(page.getByRole("button", { name: `下移 ${TASKS[1]!.name}` })).toBeFocused();
  await page.getByRole("button", { name: "已處理，移除提醒" }).first().click();
  await expect(page.getByRole("button", { name: "已處理，移除提醒" })).toHaveCount(1);
  for (const total of [4, 5]) {
    await page.getByRole("button", { name: "新增任務" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("連續幾次沒進展就停")).toHaveValue("4");
    await dialog.getByLabel("任務名稱").fill(`新增的任務 ${total}`);
    await dialog.getByLabel("任務目標").fill("完成一件事");
    await dialog.getByLabel("怎樣算完成").fill("看到結果");
    await dialog.getByRole("button", { name: "儲存" }).click();
    await expect(dialog).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: "新增任務" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "新增任務" })).toHaveAccessibleDescription("最多 5 個任務");
  for (const total of [4, 5]) {
    await page.getByRole("button", { name: `編輯 新增的任務 ${total}` }).click();
    await page.getByRole("button", { name: "刪除任務" }).click();
    if (total === 4) await checkLayout(page, "task-delete");
    await page.getByRole("dialog").getByRole("button", { name: "刪除任務" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await page.getByRole("button", { name: `編輯 ${TASKS[0]!.name}` }).click();
  await expect(page.getByRole("button", { name: "刪除任務" })).toBeDisabled();
  s.done();
});

test("編輯任務：畫面檢查與後端指出的欄位都標在原處，內容不消失", async ({ page }) => {
  const s = await open(page, `${AT}/tasks`, { personas: CONFIRMED, tasks: SPEC }, { saveTasks: () => contractError("validation_failed", { details: [{ path: "/tasks/1/startConditions/startUrl", message: "後端指出的網址問題。" }, { path: "/tasks/0/name", message: "另一個任務的問題。" }] }) });
  await page.getByRole("button", { name: `編輯 ${TASKS[1]!.name}` }).click();
  const dialog = page.getByRole("dialog");
  await checkLayout(page, "task-edit");
  await dialog.getByLabel("操作上限").fill("500");
  await dialog.getByLabel("任務目標").fill("");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog.getByRole("alert")).toContainText("有 2 個欄位需要修正");
  await expect(dialog.getByLabel("任務目標")).toBeFocused();
  await checkLayout(page, "task-edit-invalid");
  expect(s.api.count("saveTasks")).toBe(0);
  await dialog.getByLabel("操作上限").fill("20");
  await dialog.getByLabel("任務目標").fill("新的目標");
  await dialog.getByRole("button", { name: "儲存" }).click();
  await expect(dialog.getByLabel("起始網址")).toHaveAccessibleDescription(/後端指出的網址問題/);
  await expect(dialog.getByRole("alert")).toContainText("任務 1：另一個任務的問題。");
  await expect(dialog.getByLabel("任務目標")).toHaveValue("新的目標");
  s.done();
});

const needsLogin = TASKS.map((t, i) => (i === 2 ? { ...t, startConditions: { ...t.startConditions, login: "logged_in" as const, credentialRef: null } } : t));
test("缺少測試帳號：不能確認，可新增帳號或改成不需登入", async ({ page }) => {
  const s = await open(page, `${AT}/tasks`, { personas: CONFIRMED, tasks: tasks({ tasks: needsLogin as never, reviewItems: [review("missing_credential", TASKS[2]!.taskId, "這個任務需要登入。")] }) }, {
    saveTasks: (body: { tasks: never }) => { s.data.tasks = tasks({ version: 2, tasks: body.tasks }); return ok(s.data.tasks); },
  });
  await expect(decision(page).getByRole("button", { name: "確認說明書" })).toBeDisabled();
  await checkLayout(page, "task-nocred");
  await page.getByRole("button", { name: "新增測試帳號" }).click();
  await expect(page.getByRole("dialog")).toContainText("人設與任務要重新確認");
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "改成不需登入" }).click();
  await expect(decision(page).getByRole("button", { name: "確認說明書" })).toBeEnabled();
  s.done();
});

test("任務確認：版本衝突不送出第二次；確認後可以開始測試", async ({ page }) => {
  let conflict = true;
  const s = await open(page, `${AT}/tasks`, { personas: CONFIRMED, tasks: SPEC }, { confirmTasks: () => { if (conflict) return contractError("version_conflict"); s.data.tasks = tasks({ version: 3, status: "confirmed" }); return ok(s.data.tasks); } });
  await page.getByRole("button", { name: "確認說明書" }).click();
  await expect(page.getByRole("alert")).toContainText("這份任務在其他地方改過了");
  await expect(page.getByRole("button", { name: /^編輯 / })).toHaveCount(0);
  await checkLayout(page, "task-conflict");
  conflict = false;
  s.data.tasks = tasks({ version: 3 });
  await page.getByRole("button", { name: "載入最新內容" }).click();
  await page.getByRole("button", { name: "確認說明書" }).click();
  await expect(decision(page).getByRole("button", { name: "開始測試" })).toBeEnabled();
  await expect(decision(page)).toContainText("費用由你的 Claude 帳號支付");
  await expect(decision(page)).toContainText("共 18 次");
  await checkLayout(page, "task-confirmed");
  await page.getByRole("button", { name: "修改任務" }).click();
  await checkLayout(page, "task-reedit");
  expect(s.api.count("confirmTasks")).toBe(2);
  s.done();
});

test("需重新確認：人設確認前先引導；確認後可沿用或重新產生", async ({ page }) => {
  const s = await open(page, `${AT}/tasks`, { personas: personas({ version: 2 }), tasks: tasks({ status: "needs_review" }) }, { saveTasks: () => { s.data.tasks = tasks({ version: 2, personaSetVersion: 2 }); return ok(s.data.tasks); } });
  await expect(decision(page).getByRole("link", { name: "前往受測人設" })).toBeVisible();
  await checkLayout(page, "task-review-personas-first");
  s.data.personas = personas({ version: 2, status: "confirmed" });
  await page.reload();
  await expect(main(page)).toContainText("人設已改成第 2 版");
  await checkLayout(page, "task-review");
  await page.getByRole("button", { name: "重新產生任務" }).click();
  await checkLayout(page, "task-regenerate");
  await page.getByRole("button", { name: "保留目前的任務" }).click();
  await page.getByRole("button", { name: "沿用這些任務" }).click();
  await expect(main(page)).toContainText("草稿・第 2 版");
  s.done();
});

test("另一輪測試還在執行", async ({ page }) => {
  const s = await open(page, `${AT}/tasks`, { personas: CONFIRMED, tasks: tasks({ status: "confirmed" }), runs: [{ ...RUNS[0]!, status: "running", completeness: null } as RunSummary] });
  await expect(main(page)).toContainText("另一輪測試還在執行");
  await expect(decision(page).getByRole("link", { name: "查看執行中的測試" })).toBeVisible();
  await checkLayout(page, "start-busy");
  s.done();
});
