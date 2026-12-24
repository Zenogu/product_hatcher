// 真正的 Chromium。各測試互不相依、同時執行，但同時最多兩個瀏覽器。
import { afterAll, beforeAll, describe, expect as globalExpect, test, type ExpectStatic } from "vitest";
import { createSession, openAndObserve, type OpenResult, type SessionOptions } from "../../../src/server/browser/index.ts";
import type { ModelObservation } from "../../../src/shared/generated/observation.schema.d.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { PAGES } from "./pages.ts";
import { alive, colorBox, decodePng, limiter, ownBrowsers, serve } from "./support.ts";

const slots = limiter(2), RED: [number, number, number] = [255, 0, 0];
const valid = validator<ModelObservation>("observation.schema.json"), validProject = validator("project.schema.json#/properties/accessCheck");
let site: Awaited<ReturnType<typeof serve>>, forbidden: Awaited<ReturnType<typeof serve>>, forbiddenHits = 0;

beforeAll(async () => {
  forbidden = await serve((_, res) => { forbiddenHits++; res.setHeader("access-control-allow-origin", "*"); res.end("SECRET-product"); });
  site = await serve((req, res) => {
    const url = new URL(req.url!, "http://x"), status = /^\/status\/(\d+)$/.exec(url.pathname);
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (status) return void res.writeHead(Number(status[1])).end(`<h1>錯誤頁 ${status[1]}</h1>`);
    if (url.pathname === "/basic") return void res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end("no");
    if (url.pathname === "/slow") return void setTimeout(() => res.end("載入完成"), Number(url.searchParams.get("ms")));
    if (url.pathname === "/hang") return;
    if (url.pathname === "/to") return void res.writeHead(302, { location: url.searchParams.get("u")! }).end();
    if (url.pathname === "/file") return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=a.bin" }).end("x");
    if (url.pathname === "/attack") return void res.end(`<meta charset=utf-8><p id=p>…</p><script>(async()=>{const o="127.0.0.1:${forbidden.port}",r=[];
      for(const u of ["http://"+o,"http://localhost:${forbidden.port}","/to?u=http://"+o])r.push(await fetch(u,{mode:"no-cors"}).then(()=>"通",()=>"擋"));
      r.push(await new Promise(d=>{const w=new WebSocket("ws://"+o);w.onopen=()=>d("通");w.onerror=()=>d("擋")}));p.textContent=r.join("")})()</script><iframe src="http://127.0.0.1:${forbidden.port}/"></iframe>`);
    const page = PAGES[url.pathname];
    if (page === undefined) res.statusCode = 404;
    res.end(page ?? "not found");
  });
});
afterAll(async () => {
  const left = await ownBrowsers();
  await Promise.all([site.close(), forbidden.close()]);
  globalExpect(left, "殘留的 Chromium 程序").toEqual([]);
}, 30_000);

const visit = (path: string, options: SessionOptions = {}): Promise<OpenResult> => slots(1, () => openAndObserve(path.startsWith("http") ? path : site.origin + path, options));
/** 互不影響的頁面共用一個工作階段，省下重複啟動瀏覽器的時間。 */
const visitAll = (paths: string[], options: SessionOptions = {}): Promise<OpenResult[]> => slots(1, async () => {
  const session = await createSession({ dialogs: "dismiss", ...options }), results: OpenResult[] = [];
  try { for (const path of paths) results.push(await session.open(path.startsWith("http") ? path : site.origin + path)); return results; } finally { await session.close(); }
});
/** 觀察結果一定符合契約、截圖一定是 1280×800，而且沒有任何隱藏標記。 */
function check(expect: ExpectStatic, result: OpenResult) {
  const { screenshotPath: _, ...access } = { screenshotPath: null, ...result.access };
  expect(validProject({ ...access, screenshotPath: null }), JSON.stringify(validProject.errors)).toBe(true);
  const { observation, screenshot } = result;
  if (!observation || !screenshot) throw new Error(`沒有畫面：${result.access.message}`);
  expect(valid(observation), JSON.stringify(valid.errors)).toBe(true);
  const text = JSON.stringify(observation);
  expect(text.match(/SECRET[\w-]*/g) ?? []).toEqual([]);
  expect(text).not.toContain(site.origin);
  const png = decodePng(screenshot);
  expect([png.width, png.height]).toEqual([1280, 800]);
  return { observation, png, named: (label: string) => observation.elements.find((e) => e.visibleLabel === label) };
}
const near = (expect: ExpectStatic, a: ModelObservation["elements"][number]["box"], b: typeof a) => { for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(a[k] - b[k]), `${k}：${a[k]} 與 ${b[k]}`).toBeLessThanOrEqual(1); };

// 時限包含排隊等瀏覽器名額的時間；產品本身的時限另外由各測試檢查。
describe.concurrent("真正的 Chromium", { timeout: 300_000 }, () => {
  test("各種隱藏方式都不外洩，看得到的內容仍保留", async ({ expect }) => {
    const { observation, named } = check(expect, await visit("/hidden"));
    for (const text of ["常見問題", "第一行", "看得到", "可見連結", "畫面上有的字", "透明層下的字"]) expect(observation.visibleText).toContain(text);
    expect(named("可見連結")?.role).toBe("link");
    expect(observation.elements.filter((e) => e.role === "button" && e.visibleLabel === null)).toHaveLength(1); // 純圖示按鈕
    expect(observation.elements.filter((e) => e.role === "link")).toHaveLength(1); // 沒有畫出來的空連結不列
    expect(observation.elements.find((e) => e.role === "select")).toMatchObject({ value: "請選擇", options: null });
    expect(observation.elements.find((e) => e.role === "password")).toMatchObject({ value: null });
    expect(observation.elements.find((e) => e.role === "textbox")).toMatchObject({ visibleLabel: null, value: "已填內容" });
  });

  test("表單元素的名稱、值與狀態", async ({ expect }) => {
    const { observation, named } = check(expect, await visit("/form"));
    expect(named("姓名")).toMatchObject({ role: "textbox", value: "王小明" });
    expect(named("搜尋書名")).toMatchObject({ role: "textbox", value: null });
    expect(named("同意條款")).toMatchObject({ role: "checkbox", states: ["checked"] });
    expect(named("自訂勾選")).toMatchObject({ role: "checkbox", states: ["checked"] });
    expect(named("送出")).toMatchObject({ role: "button", enabled: false });
    expect(named("BOLD")).toMatchObject({ role: "button", enabled: true, states: ["pressed"] });
    expect(named("卡片說明")).toMatchObject({ role: "clickable" });
    expect(observation.elements.find((e) => e.role === "select")).toMatchObject({ value: "乙", options: ["甲", "乙"] });
    expect(observation.elements.find((e) => e.value === "焦點")).toMatchObject({ states: ["focused"] });
    expect(observation.visibleText).toContain("這是一段文字。");
  });

  test("iframe：座標與截圖一致，被外層蓋住或隱藏的不收", async ({ expect }) => {
    const { observation, png } = check(expect, await visit("/frame"));
    expect(observation.visibleText).toContain("內層文字");
    const button = observation.elements.find((e) => e.role === "button")!;
    near(expect, button.box, { x: 135, y: 245, width: 80, height: 30 });
    near(expect, button.box, colorBox(png, RED));
  });

  test("open shadow root 與插槽", async ({ expect }) => {
    const { observation, named } = check(expect, await visit("/shadow"));
    for (const text of ["影子文字", "插槽文字", "第二層連結"]) expect(observation.visibleText).toContain(text);
    expect([named("影子按鈕")?.role, named("第二層連結")?.role]).toEqual(["button", "link"]);
  });

  test("捲動後的位置、座標與可捲動方向", async ({ expect }) => {
    const [scrolled, locked] = await visitAll(["/scroll", "/locked"]);
    const { observation, png } = check(expect, scrolled!);
    expect(observation.scroll).toEqual({ x: 40, y: 900 });
    expect(observation.canScroll).toEqual({ up: true, down: true, left: true, right: true });
    near(expect, observation.elements[0]!.box, { x: 300, y: 300, width: 120, height: 40 });
    near(expect, observation.elements[0]!.box, colorBox(png, RED));
    expect(check(expect, locked!).observation.canScroll.down).toBe(false);
  });

  test("頁面內的彈窗：蓋住的按鈕不列", async ({ expect }) => {
    const [first, second] = await visitAll(["/overlay", "/modal"]);
    const overlay = check(expect, first!);
    expect(overlay.observation.elements.map((e) => e.visibleLabel)).toEqual(["確定"]);
    expect(overlay.observation.visibleText).toContain("背景文字");
    const modal = check(expect, second!);
    expect(modal.observation.elements.map((e) => e.visibleLabel)).toEqual(["知道了"]);
  });

  test("瀏覽器對話框：檢查網址時自動取消，工作階段則保留", async ({ expect }) => {
    const opened = check(expect, await visit("/alert"));
    expect(opened.observation).toMatchObject({ dialog: null });
    expect(opened.observation.visibleText).toContain("公告後的內容");
    await slots(1, async () => {
      const session = await createSession();
      try {
        for (const [path, dialog] of [["/alert", { kind: "alert", message: "本站公告" }]] as const) {
          const { observation, screenshot } = await session.open(site.origin + path);
          expect(valid(observation), JSON.stringify(valid.errors)).toBe(true);
          expect([observation?.dialog, observation?.elements, screenshot]).toEqual([dialog, [], null]);
        }
      } finally { await session.close(); }
    });
  });

  test("載入後才跳出的對話框也會保留", ({ expect }) => slots(1, async () => {
    const session = await createSession();
    try {
      await session.open(`${site.origin}/confirm`);
      expect((await session.observe()).observation.dialog).toEqual({ kind: "confirm", message: "要繼續嗎" });
    } finally { await session.close(); }
  }));

  test("慢載入：等到內容出現", async ({ expect }) => {
    for (const r of await visitAll(["/late", "/slow?ms=1500"])) { expect(check(expect, r).observation.visibleText).toBe("載入完成"); expect(r.settled).toBe(true); }
  });

  test("iframe 一直沒有回應時，主畫面仍可觀察", async ({ expect }) => {
    expect(check(expect, await visit("/frame-hang")).observation.visibleText).toBe("主頁");
  });

  test("永不停止的動畫：不影響內容時視為穩定，內容一直變時到上限就繼續", async ({ expect }) => {
    const results = await visitAll(["/spinner", "/clock"]);
    for (const r of results) check(expect, r);
    expect(results.map((r) => r.settled)).toEqual([true, false]);
  });

  test("回應狀態與登入、真人驗證", async ({ expect }) => {
    const cases: [string, string][] = [["/form", "reachable"], ["/status/401", "login_required"], ["/basic", "login_required"], ["/status/403", "access_denied"], ["/status/500", "unreachable"], ["/status/503", "unreachable"], ["/missing", "unreachable"], ["/login", "login_required"], ["/to?u=/login", "login_required"], ["/redirect-js", "login_required"], ["/robot", "human_verification_required"], ["/file", "unreachable"]];
    const results = await visitAll(cases.map(([path]) => path));
    expect(results.map((r, i) => [cases[i]![0], r.access.status])).toEqual(cases);
    results.forEach((r, i) => { if (!["/basic", "/file"].includes(cases[i]![0])) check(expect, r); });
    expect(results[8]!.access.finalUrl).toBe(`${site.origin}/login`);
  });

  test("無法連線與逾時", async ({ expect }) => {
    const closed = await serve(() => {});
    await closed.close();
    const [refused, unknown, hang] = await visitAll([closed.origin, "http://no-such-site.invalid/", "/hang"], { navigationTimeoutMs: 3000 });
    for (const r of [refused, unknown, hang]) expect(r).toMatchObject({ access: { status: "unreachable", finalUrl: null }, observation: null, screenshot: null });
    expect(hang!.access.message).toBe("網站太久沒有回應。");
  });

  test("網站沒有回傳網頁（204）時是網站的問題，不是瀏覽器錯誤", async ({ expect }) => {
    expect(await visit("/status/204")).toMatchObject({ access: { status: "unreachable" }, observation: null });
  });

  test("不允許的網址直接拒絕", async ({ expect }) => {
    await slots(1, async () => {
      const session = await createSession();
      try {
        for (const url of ["file:///C:/Windows/win.ini", "about:blank", "javascript:1", "不是網址", "http://user:pw@127.0.0.1/", "http://127.0.0.1:4310/", "http://localhost:4312/"]) await expect(session.open(url), url).rejects.toMatchObject({ code: "url_not_allowed" });
      } finally { await session.close(); }
    });
  });

  test("網頁連不到本產品：直接開啟、轉址、背景請求、WebSocket、iframe", async ({ expect }) => {
    const options = { blockedPorts: [forbidden.port] };
    const [direct, redirected, attack] = await visitAll([forbidden.origin, `/to?u=${forbidden.origin}`, "/attack"], options);
    expect([direct!.access.status, redirected!.access.status]).toEqual(["unreachable", "unreachable"]);
    expect(check(expect, attack!).observation.visibleText).toContain("擋擋擋擋");
    expect(forbiddenHits).toBe(0);
  });

  test("彈出視窗、本機檔案與權限", async ({ expect }) => {
    const [popup, local, permissions] = await visitAll(["/popup", "/local", "/permissions"]);
    expect(check(expect, popup!).observation).toMatchObject({ openTabs: 1, visibleText: "主頁" });
    expect(check(expect, local!).observation.visibleText).toBe("主頁");
    expect(check(expect, permissions!).observation.visibleText).toBe("定位 denied；通知 denied");
  });

  test("兩個工作階段的 cookie 與儲存互不相通", ({ expect }) => slots(2, async () => {
    const [a, b] = await Promise.all([createSession(), createSession()]);
    try {
      const read = async (s: typeof a) => (await s.open(`${site.origin}/store`)).observation?.visibleText;
      expect(await read(a)).toBe("先前：|");
      expect(await read(a)).toBe("先前：k=1|1");
      expect(await read(b)).toBe("先前：|");
      expect((await a.observe()).observation.observationIndex).toBe(3);
    } finally { await Promise.all([a.close(), b.close()]); }
  }));

  test("大型頁面仍在時限內", async ({ expect }) => {
    const { observation } = check(expect, await visit("/huge"));
    expect(observation.elements.length).toBeGreaterThan(30);
    expect(observation.elements.length).toBeLessThan(60);
  });

  test("頁面凍結時以錯誤結束，不會一直等", async ({ expect }) => {
    await expect(visit("/freeze")).rejects.toMatchObject({ code: "browser_tool_failed" });
  });

  // 占用兩個名額，所以此時這個測試程序底下只有這一個瀏覽器。
  test.for([["renderer", "網頁程序當掉"], ["browser", "整個瀏覽器被關閉"]] as const)("%s：%s，回報錯誤且不殘留", ([type], { expect }) => slots(2, async () => {
    const session = await createSession({ settleTimeoutMs: 60_000 });
    try {
      const failed = expect(session.open(`${site.origin}/clock`)).rejects.toMatchObject({ code: "browser_crashed" });
      const processes = await ownBrowsers(), victims = processes.filter((p) => p.type === type);
      expect(victims.length).toBeGreaterThan(0);
      for (const { pid } of victims) process.kill(pid);
      await failed;
      await session.close();
      await expect.poll(() => processes.filter((p) => alive(p.pid)), { timeout: 10_000 }).toEqual([]);
    } finally { await session.close(); }
  }));

  test("取消：啟動前、啟動途中、開頁途中、觀察途中，程序都會結束", async ({ expect }) => {
    await expect(visit("/form", { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "interrupted" });
    await slots(1, () => expect(openAndObserve(`${site.origin}/form`, { signal: AbortSignal.timeout(100) })).rejects.toMatchObject({ code: "interrupted" }));
    await Promise.all(["/hang", "/clock"].map((path) => slots(1, async () => {
      const controller = new AbortController(), session = await createSession({ signal: controller.signal });
      const opening = session.open(site.origin + path);
      const failed = expect(opening).rejects.toMatchObject({ code: "interrupted" });
      await new Promise((resolve) => setTimeout(resolve, 800));
      const cancelled = Date.now();
      controller.abort();
      await failed;
      expect(Date.now() - cancelled).toBeLessThan(1000);
      await session.close();
      await expect(session.observe()).rejects.toMatchObject({ code: "interrupted" });
    })));
  });
});
