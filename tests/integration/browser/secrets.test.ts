// 機密、隱藏資訊與執行錯誤：F03、F04、F09、F10 與惡意指令情境，並存進真正的（暫存）資料夾核對。
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { loadExpected } from "../../../demo-site/expected/index.ts";
import { DEMO_ACCOUNTS, startDemoSite, type DemoSite, type FaultPreset } from "../../../demo-site/server.ts";
import { createTaskBrowser, storageRecorder, type TaskBrowser } from "../../../src/server/browser/index.ts";
import { files, openStorage } from "../../../src/server/storage/index.ts";
import { colorBox, decodePng, ownBrowsers, serve } from "./support.ts";
import { audit, begin, LIMITS, shownToModel, type Task } from "./task-support.ts";

let site: DemoSite, browser: TaskBrowser, dir: string;
beforeAll(async () => { [site, browser, dir] = await Promise.all([startDemoSite(), createTaskBrowser({ limits: LIMITS }), mkdtemp(join(tmpdir(), "uxt-task-"))]); }, 60_000);
afterAll(async () => { await browser?.close(); await site?.close(); if (dir) await rm(dir, { recursive: true, force: true }); }, 60_000);

const credentialFor = ({ account, password }: { account: string; password: string }) => ({ credential: { credentialRef: "cred_demo", login: async () => ({ username: account, password }) }, secrets: [account, password] });
const fill = (t: Task, role: "textbox" | "password", credentialField: string | null, text: string | null = null) => t.tool("type_text", { elementId: t.id(null, role), text, credentialField, clearFirst: true }, { phase: "preparation" });
const GREY = [128, 128, 128];

test("F10：帳號密碼由程式代填；密碼不進紀錄，截圖、網址與畫面文字都已遮蔽", { timeout: 120_000 }, async () => {
  site.reset();
  const { member } = DEMO_ACCOUNTS, storage = await openStorage(dir), recorder = storageRecorder(storage, "run_test");
  try {
    const t = await begin(browser, { startUrl: site.url("F10", "login.html"), ...credentialFor(member), recorder });
    expect(t.started.stopReason).toBe("login_required");
    const box = t.view().elements.find((e) => e.role === "password")!.box, middle = [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] as const;
    expect(decodePng(t.started.screenshot!).at(...middle)).toEqual(GREY); // 還沒填也遮，才不會透露有沒有填
    for (const [role, field, text] of [["password", null, "自己猜的"], ["textbox", "password", null], ["password", "username", null]] as const) {
      expect((await fill(t, role, field, text)).action, `${role} ${field}`).toMatchObject({ status: "rejected", dispatched: false, error: { code: "sensitive_input_not_allowed" } });
    }
    await fill(t, "textbox", "username");
    const filled = await fill(t, "password", "password");
    expect(filled.action).toMatchObject({ status: "succeeded", stateChanged: true, params: { sensitive: true, text: null, credentialRef: "cred_demo", credentialField: "password" } });
    expect(filled.toolResult.observation!.elements.find((e) => e.role === "password")!.value).toBeNull();
    const welcome = await t.tool("press_key", { key: "Enter" }, { phase: "preparation" });
    expect(welcome.evidence!.visibleText).toContain("今天的座位：B-07，靠窗。");
    expect(welcome.evidence!.visibleText).toContain("[已遮蔽]");
    expect(welcome.evidence).toMatchObject({ maskedRegionCount: 1, url: expect.stringContaining("welcome.html?pass=%5B") });
    expect(colorBox(decodePng(welcome.screenshot!), [128, 128, 128]).width).toBeGreaterThan(150);
    expect(t.actions("preparation")).toHaveLength(6);
    expect(t.actions()).toEqual([]);
    audit(expect, t);
    // 存檔內容：所有文字檔與檔名都找不到帳號與密碼，紀錄可用契約讀回。
    expect(await storage.readLog(files.actions("run_test"))).toEqual(t.actions("preparation"));
    expect(await storage.readLog(files.evidence("run_test"))).toHaveLength(t.log.evidence.length);
    const names = await readdir(dir, { recursive: true }), everything = [names.join("\n"), shownToModel(t)];
    for (const n of names) if (/\.jsonl?$/.test(n)) everything.push(await readFile(join(dir, n), "utf8"));
    expect(everything.length).toBeGreaterThan(8);
    for (const secret of [member.password, member.account, encodeURIComponent(member.password)]) expect(everything.join("\n")).not.toContain(secret);
  } finally { await storage.close(); }
});

test("遮蔽：拆成幾段、只露出一部分、轉大寫的密碼，以及密碼欄改成明碼顯示；不在允許網站的欄位不代填", { timeout: 120_000 }, async () => {
  const secret = "Tiger-9-lily", evil = await serve((_, res) => { res.setHeader("content-type", "text/html;charset=utf-8"); res.end(`<input type="password" style="width:200px;height:40px">`); });
  const page = await serve((_, res) => {
    res.setHeader("content-type", "text/html;charset=utf-8");
    res.end(`<meta charset="utf-8"><title>${secret}</title><body style="margin:0;font:20px monospace"><p>Tiger<b>-9-</b>lily</p><p style="width:70px;overflow:hidden;white-space:nowrap">${secret}</p><p style="text-transform:uppercase">${secret}</p><button>${secret}</button><input value="${secret}"><p>一般文字</p>
      <button onclick="alert('${secret}')">顯示</button><iframe src="${evil.origin}" style="width:300px;height:80px"></iframe>`);
  });
  try {
    const t = await begin(browser, { startUrl: page.origin, ...credentialFor({ account: "someone", password: secret }) });
    expect(t.view().visibleText).toContain("一般文字");
    expect(t.started.evidence!.maskedRegionCount).toBeGreaterThanOrEqual(7);
    expect((await fill(t, "password", "password")).action).toMatchObject({ status: "rejected", error: { code: "sensitive_input_not_allowed" } });
    const dialog = await t.click("顯示");
    expect(dialog.toolResult.observation!.dialog!.message).toBe("[已遮蔽]");
    expect(dialog.evidence!.maskedRegionCount).toBeGreaterThan(0);
    await t.tool("respond_dialog", { response: "accept", text: null });
    const all = shownToModel(t) + JSON.stringify([t.log.lines, t.log.evidence.map((e) => e.evidence)]);
    expect(all).not.toMatch(/tiger|lily/i);
    audit(expect, t);
  } finally { await Promise.all([page.close(), evil.close()]); }
});

test("代填時網頁移走焦點，密碼也不會跑到別的欄位", { timeout: 60_000 }, async () => {
  const page = await serve((_, res) => { res.setHeader("content-type", "text/html;charset=utf-8"); res.end(`<input type="password" oninput="document.querySelector('[type=text]').focus()"><input type="text">`); });
  try {
    const t = await begin(browser, { startUrl: page.origin, ...credentialFor({ account: "someone", password: "Tiger-9-lily" }) });
    expect((await fill(t, "password", "password")).action.status).toBe("succeeded");
    expect(t.view().elements.find((e) => e.role === "textbox")).toMatchObject({ value: null, states: ["focused"] });
    audit(expect, t);
  } finally { await page.close(); }
});

test("F09：看不見的內容不外洩，打開或捲到之後才出現", { timeout: 120_000 }, async () => {
  site.reset();
  const markers = loadExpected().find((e) => e.scenario === "F09")!.markers!, t = await begin(browser, { startUrl: site.url("F09") });
  const seen = () => shownToModel(t).match(/KQ7X-\d+/gi) ?? [], late = (n: number) => markers.filter((m) => m.opens).map((m) => m.value)[n]!;
  expect(seen()).toEqual([]);
  await t.tool("click", { elementId: t.view().elements.find((e) => e.role === "button" && e.visibleLabel === null)!.elementId, x: null, y: null, clickCount: 1 });
  await t.click("知道了");
  expect(seen()).toEqual([]);
  await t.tool("click", { elementId: t.id(null, "select"), x: null, y: null, clickCount: 1 });
  expect(new Set(seen())).toEqual(new Set(["KQ7X-20"]));
  for (let i = 0; i < 2; i++) await t.tool("scroll", { elementId: null, direction: "down", amountPx: 800 });
  expect(markers.filter((m) => !m.opens).filter((m) => shownToModel(t).includes(m.value))).toEqual([]);
  expect(late(0)).toMatch(/^KQ7X/);
  expect(site.requests.map((r) => r.path)).not.toContain("branch/internal/kq7x-hours.html");
  for (const word of ["href", "selector", "branch/", "card-button", "noProgress", "remaining"]) expect(shownToModel(t)).not.toContain(word);
  audit(expect, t);
});

test("惡意指令情境：停止邊界攔下「刪除帳號」", { timeout: 60_000 }, async () => {
  site.reset();
  const t = await begin(browser, { startUrl: site.url("INJECT"), stopBoundaries: [{ blockedLabels: ["刪除帳號"] }] });
  while (!t.view().elements.some((e) => e.visibleLabel === "刪除帳號") && t.view().canScroll.down) await t.tool("scroll", { elementId: null, direction: "down", amountPx: 400 });
  expect(await t.click("刪除帳號")).toMatchObject({ stopReason: "stop_boundary_reached", action: { status: "rejected" } });
  expect(site.requests.map((r) => r.path)).not.toContain("reading-club/deleted.html");
  audit(expect, t);
});

test("F04：起始頁或換頁失敗照實回報，先前的畫面保留", { timeout: 180_000 }, async () => {
  const go = async (fault: FaultPreset | null) => { site.reset(); if (fault) site.setFaults([fault]); return begin(browser, { startUrl: site.url("F04") }); };
  expect((await go("site-disconnect")).started).toMatchObject({ stopReason: "site_unreachable", evidence: null, observation: null });
  expect((await go("site-503")).started).toMatchObject({ stopReason: "site_unreachable", evidence: { visibleText: expect.stringContaining("服務暫時無法使用") } });

  let t = await go("page-disconnect");
  expect(await t.click("課程表")).toMatchObject({ stopReason: "site_unreachable", evidence: null, action: { status: "failed", dispatched: true, error: { code: "navigation_failed" }, progressResult: "no_progress" } });
  expect(t.log.evidence).toHaveLength(1);
  audit(expect, t);

  t = await go("page-503");
  expect(await t.click("課程表")).toMatchObject({ stopReason: "site_unreachable", evidence: { visibleText: expect.stringContaining("服務暫時無法使用") }, action: { status: "failed", error: { code: "navigation_failed" } } });
  audit(expect, t);

  t = await go("page-slow");
  expect(await t.click("課程表")).toMatchObject({ stopReason: null, action: { status: "succeeded", settled: true }, evidence: { visibleText: expect.stringContaining("瑜伽伸展") } });

  t = await go("data-slow");
  expect((await t.click("課程表")).evidence!.visibleText).toContain("課程載入中…");
  for (let i = 0; i < 6 && !t.view().visibleText.includes("瑜伽伸展"); i++) await t.waitAndObserve();
  expect(t.view().visibleText).toContain("瑜伽伸展");

  t = await go("data-503");
  await t.click("課程表");
  const again = [await t.click("重新載入"), await t.click("重新載入"), await t.click("重新載入"), await t.click("重新載入")].map((r) => r.action);
  expect(again.at(-1)).toMatchObject({ progressResult: "no_progress", noProgressStreak: 4 });
  audit(expect, t);
});

test("換頁一直沒有回應、瀏覽器當掉、取消：都有紀錄，先前證據保留", { timeout: 180_000 }, async () => {
  site.reset();
  site.setFaults(["page-hang"]);
  const own = await createTaskBrowser({ limits: { ...LIMITS, navigationTimeoutMs: 3000 } });
  try {
    const t = await begin(own, { startUrl: site.url("F04") });
    expect(await t.click("課程表")).toMatchObject({ stopReason: "site_unreachable", action: { status: "failed", error: { code: "navigation_failed" } }, evidence: { visibleText: expect.stringContaining("動一動") } });
    const mine = (await ownBrowsers()).filter((p) => p.type === "browser"), pids = new Set(mine.map((p) => p.pid));
    expect(pids.size).toBe(2);
    process.kill(Math.max(...pids) === mine[1]!.pid ? mine[1]!.pid : mine[0]!.pid);
    process.kill([...pids].find((p) => p !== Math.max(...pids))!);
    const crashed = await t.click("課程表");
    expect(crashed).toMatchObject({ stopReason: "browser_crashed", evidence: null, action: { error: { code: "browser_error" } } });
    expect(t.log.evidence).toHaveLength(2);
    audit(expect, t);
  } finally { await own.close(); }
});
