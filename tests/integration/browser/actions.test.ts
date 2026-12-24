// 每種操作的送出方式、結果與界線。測試頁會把真正收到的事件回報給伺服器，不只看執行器自己的紀錄。
import { afterAll, beforeAll, expect, test } from "vitest";
import { createTaskBrowser, type TaskBrowser } from "../../../src/server/browser/index.ts";
import { ownBrowsers, serve } from "./support.ts";
import { audit, begin, LIMITS, shownToModel, type Setup, type Task } from "./task-support.ts";

const at = (x: number, y: number, w = 200, h = 40) => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
const html = (body: string) => `<!doctype html><meta charset="utf-8"><title>測試頁</title><style>body{margin:0;font:16px sans-serif}</style>${body}<script>
  const hit=(name)=>navigator.sendBeacon("/hit",name);for(const t of ["pointerdown","dblclick"])addEventListener(t,e=>hit(t+":"+e.clientX+","+e.clientY),true)</script>`;
let site: Awaited<ReturnType<typeof serve>>, other: Awaited<ReturnType<typeof serve>>, browser: TaskBrowser, hits: string[] = [], outside: string[] = [];
const pages = (): Record<string, string> => ({
  "/": html(`<h1>首頁</h1><a href="/second">第二頁</a> <a href="${other.origin}/ad">外部網站</a> <a href="/away">轉到外部</a> <a target="_blank" href="${other.origin}/pop">外部新分頁</a> <a target="_blank" href="/second">新分頁</a> <a href="/file">下載</a> <input type="file" aria-label="x">`),
  "/second": html(`<h1>第二頁</h1><button onclick="this.textContent='好了'">按我</button>`),
  "/dialog": html(`<button onclick="this.textContent=confirm('要刪除嗎？')?'刪了':'留著'">刪除</button><button onclick="document.querySelector('p').textContent=prompt('名字？')">命名</button><p>空白</p><a href="/greeting">問候</a>`),
  "/greeting": html(`<h1>問候頁</h1><script>onload=()=>setTimeout(()=>alert("你好"),200)</script>`),
  "/targets": html(`<button style="${at(20, 20)}">蓋住</button><div style="${at(20, 20)}"></div><button disabled style="${at(20, 80)}">停用</button>
    <div style="${at(20, 140)}cursor:pointer" onclick="hit('card')">卡片</div><button style="${at(300, 20)}" onclick="hit('ok')">正常</button><p style="${at(20, 700)}">說明文字</p>
    <button style="${at(300, 80)}" ondblclick="this.textContent='兩下'">連點</button><div style="${at(300, 140)}background:#eee" onmouseenter="t.hidden=false">提示區</div><p id="t" hidden style="${at(300, 200)}">提示內容</p>
    <button style="${at(300, 260)}" onclick="for(;;);">卡死</button>`),
  "/late": html(`<button onclick="hit('late')">送件</button><p id="p">甲</p><script>setTimeout(()=>p.textContent="乙",2500)</script>`),
  "/boundary": html(`<button style="${at(20, 20)}" onclick="hit('paid')"> 確認付款 </button><form action="/paid" style="${at(20, 80)}"><input name="q" placeholder="備註"><button style="position:absolute;top:3000px">確認付款</button></form>
    <div style="${at(20, 140, 48, 40)}overflow:hidden"><button style="width:120px;white-space:nowrap;text-align:left;padding:0" onclick="hit('paid')">確認付款</button></div><iframe srcdoc="<button onclick=&quot;parent.hit('paid')&quot;>確認付款</button>" style="${at(20, 200, 300, 80)}"></iframe><button style="${at(20, 320)}" onclick="hit('fine')">付款說明</button>`),
  "/form": html(`<form action="/sent"><input name="a" value="舊的" placeholder="標題"><textarea name="b" placeholder="內文" oninput="hit('input')"></textarea><button>送出</button></form><select id="s" onchange="hit('change:'+s.value)"><option>請選擇</option><option>北區</option><option disabled>停辦</option></select><iframe src="/inner" style="width:300px;height:80px"></iframe>
    <x-box></x-box><script>customElements.define("x-box",class extends HTMLElement{constructor(){super();this.attachShadow({mode:"open"}).innerHTML='<input placeholder="影子">'}})</script>`),
  "/inner": html(`<input placeholder="內層">`),
  "/scroll": html(`<div style="${at(20, 20, 300, 200)}overflow:auto"><button style="width:200px">清單</button><div style="height:900px">內容</div></div><div style="height:1500px"></div>`),
  "/clock": html(`<button>沒反應</button><button id="n">數字 0</button><p id="p">0</p><script>let i=0;setInterval(()=>{p.textContent=n.textContent="數字 "+(++i)},1000)</script>`),
  "/ticker": html(`<button>沒反應</button><p id="p">0</p><script>let i=0;setInterval(()=>p.textContent=++i,120)</script>`),
  "/spin": html(`<style>@keyframes s{to{transform:rotate(360deg)}}</style><button>沒反應</button><div style="${at(100, 200, 60, 60)}background:red;animation:s 1s linear infinite"></div>`),
});
beforeAll(async () => {
  other = await serve((req, res) => { outside.push(req.url!); res.end("外面"); });
  site = await serve((req, res) => {
    if (req.url === "/hit") return void req.on("data", (d) => hits.push(String(d))).on("end", () => res.end());
    if (req.url === "/away") return void res.writeHead(302, { location: `${other.origin}/redirected` }).end();
    if (req.url === "/file") return void res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": "attachment; filename=a.bin" }).end("x");
    res.setHeader("content-type", "text/html; charset=utf-8");
    const path = req.url!.split("?")[0]!, page = pages()[path];
    if (path === "/sent" || path === "/paid") hits.push(req.url!);
    res.end(page ?? html(`<h1>${path}</h1>`));
  });
  browser = await createTaskBrowser({ limits: { ...LIMITS, actionTimeoutMs: 4000 } });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await Promise.all([site?.close(), other?.close()]);
  expect(await ownBrowsers(), "殘留的 Chromium 程序").toEqual([]);
}, 60_000);
const open = (path: string, more: Partial<Setup> = {}): Promise<Task> => { hits = []; outside = []; return begin(browser, { startUrl: site.origin + path, ...more }); };
const check = (task: Task) => { audit(expect, task); expect(shownToModel(task)).not.toContain(site.origin); };
const point = (x: number, y: number) => ({ elementId: null, x, y, clickCount: 1 });
const received = (name: string) => hits.filter((h) => h.startsWith(name));

test("對話框：有截圖、只能先回應、三種回應都生效", { timeout: 60_000 }, async () => {
  const t = await open("/dialog"), first = await t.click("刪除");
  expect(first.action).toMatchObject({ status: "succeeded", progressResult: "progress" });
  expect(first.toolResult.observation).toMatchObject({ dialog: { kind: "confirm", message: "要刪除嗎？" }, elements: [] });
  expect(first.evidence).toMatchObject({ visibleText: "要刪除嗎？", state: { openLayers: ["對話框：要刪除嗎？"] } });
  expect((await t.tool("press_key", { key: "Enter" })).toolResult).toMatchObject({ errorCode: "target_obscured", observation: { dialog: { kind: "confirm" } } });
  expect((await t.tool("respond_dialog", { response: "dismiss", text: null })).toolResult.observation!.visibleText).toContain("留著");
  expect((await t.tool("respond_dialog", { response: "accept", text: null })).toolResult).toMatchObject({ ok: false, errorCode: "no_dialog" });
  await t.click("命名");
  expect((await t.tool("respond_dialog", { response: "accept", text: "小青" })).toolResult.observation!.visibleText).toContain("小青");
  const greeted = await t.click("問候"), later = greeted.toolResult.observation!.dialog ? greeted : await t.waitAndObserve();
  expect(later.evidence).toMatchObject({ visibleText: "你好", url: `${site.origin}/greeting` });
  await t.tool("respond_dialog", { response: "accept", text: null });
  check(t);
});

test("允許網站：連結、轉址、新分頁都出不去，原畫面保留；允許的新分頁可來回", { timeout: 90_000 }, async () => {
  const t = await open("/");
  for (const label of ["外部網站", "轉到外部", "外部新分頁"]) {
    const { action, toolResult } = await t.click(label);
    expect(action, label).toMatchObject({ status: "failed", dispatched: true, error: { code: "origin_not_allowed" }, progressResult: "no_progress", urlAfter: `${site.origin}/` });
    expect(toolResult.observation, label).toMatchObject({ openTabs: 1 });
  }
  expect(outside).toEqual([]);
  expect((await t.tool("navigate", { destination: "previous_tab" })).toolResult.errorCode).toBe("navigation_failed");
  expect((await t.click("新分頁")).toolResult.observation).toMatchObject({ openTabs: 2, visibleText: "第二頁\n按我" });
  expect((await t.tool("navigate", { destination: "back" })).toolResult).toMatchObject({ errorCode: "navigation_failed", message: "沒有上一頁。" });
  expect((await t.tool("navigate", { destination: "previous_tab" })).toolResult.observation!.visibleText).toContain("首頁");
  check(t);
});

test("返回、重新整理、回起始頁；第一頁沒有上一頁", { timeout: 60_000 }, async () => {
  const t = await open("/");
  expect((await t.tool("navigate", { destination: "back" })).action).toMatchObject({ status: "failed", dispatched: false, error: { code: "navigation_failed" } });
  await t.click("第二頁");
  await t.click("按我");
  expect((await t.tool("navigate", { destination: "reload" })).toolResult.observation!.visibleText).toBe("第二頁\n按我");
  expect((await t.tool("navigate", { destination: "back" })).action).toMatchObject({ status: "succeeded", urlAfter: `${site.origin}/` });
  await t.click("第二頁");
  expect((await t.tool("navigate", { destination: "start_page" })).action.urlAfter).toBe(`${site.origin}/`);
  check(t);
});

test("下載取消但算有變化；上傳檔案列為不支援", { timeout: 60_000 }, async () => {
  const t = await open("/");
  expect((await t.click("下載")).action).toMatchObject({ status: "succeeded", stateChanged: true });
  expect((await t.click("下載")).action.progressResult).toBe("no_progress");
  const upload = t.view().elements.find((e) => e.role === "button")!;
  expect(await t.tool("click", { elementId: upload.elementId, x: null, y: null, clickCount: 1 })).toMatchObject({ stopReason: "unsupported_interaction", action: { status: "failed" } });
  check(t);
});

test("目標檢查：蓋住、停用、不存在、不能輸入都不送出，也不重試", { timeout: 90_000 }, async () => {
  const t = await open("/targets"), errors = [
    await t.click("蓋住"), await t.click("停用"), await t.tool("click", { ...point(0, 0), elementId: "e999", x: null, y: null }),
    await t.tool("type_text", { elementId: t.id("正常"), text: "x", credentialField: null, clearFirst: false }), await t.tool("click", point(100, 100)),
  ];
  expect(errors.map((r) => [r.action.error?.code, r.action.dispatched, r.action.click])).toEqual([["target_obscured", false, null], ["target_disabled", false, null], ["target_not_found", false, null], ["target_not_editable", false, null], ["target_disabled", false, null]]);
  expect(hits).toEqual([]);
  const ok = await t.click("正常");
  await expect.poll(() => received("ok")).toHaveLength(1);
  const [x, y] = received("pointerdown")[0]!.split(":")[1]!.split(",").map(Number), p = ok.action.click!.point;
  expect(Math.abs(p.x - x!) <= 1 && Math.abs(p.y - y!) <= 1).toBe(true);
  // 用座標點到同一個按鈕，算同一動作。
  expect((await t.tool("click", point(310, 30))).action).toMatchObject({ target: { label: "正常" }, noProgressStreak: 2 });
  // 第一次點空白處會讓按鈕的焦點框消失（只有像素改變），第二次才完全沒變。
  expect((await t.tool("click", point(900, 600))).action).toMatchObject({ target: null, progressResult: "indeterminate" });
  expect((await t.tool("click", point(900, 600))).action).toMatchObject({ target: null, progressResult: "no_progress", noProgressStreak: 1 });
  expect((await t.click("連點", { clickCount: 2 })).toolResult.observation!.visibleText).toContain("兩下");
  expect(received("dblclick")).toHaveLength(1);
  expect((await t.tool("hover", { elementId: null, x: 350, y: 160 })).toolResult.observation!.visibleText).toContain("提示內容");
  check(t);
});

test("操作讓網頁卡死：記為已送出、結果不明，之後以錯誤停止", { timeout: 120_000 }, async () => {
  const own = await createTaskBrowser({ limits: { ...LIMITS, actionTimeoutMs: 1500 } });
  try {
    const t = await begin(own, { startUrl: `${site.origin}/targets` }), stuck = await t.click("卡死");
    expect(stuck).toMatchObject({ stopReason: "browser_tool_failed", evidence: null, action: { status: "unknown", dispatched: true, settled: false, progressResult: "indeterminate", error: { code: "action_timeout" } } });
    audit(expect, t);
  } finally { await own.close(); }
});

test("決策後畫面改變就不送出，並提供新畫面", { timeout: 60_000 }, async () => {
  const t = await open("/late");
  expect(t.view().visibleText).toContain("甲");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect(await t.click("送件")).toMatchObject({ action: { status: "failed", dispatched: false, error: { code: "target_not_visible" } }, toolResult: { observation: { visibleText: "送件\n乙" } } });
  expect(received("late")).toEqual([]);
  await t.click("送件");
  await expect.poll(() => received("late")).toHaveLength(1);
  check(t);
});

test("停止邊界：元素、座標、被裁切的文字、iframe、Enter 都攔下", { timeout: 90_000 }, async () => {
  const t = await open("/boundary", { stopBoundaries: [{ blockedLabels: ["確認付款"] }] }), stopped = { stopReason: "stop_boundary_reached", action: { status: "rejected", dispatched: false, error: { code: "stop_boundary" } } };
  const first = t.view().elements.find((e) => e.visibleLabel === "確認付款")!;
  expect(await t.tool("click", { elementId: first.elementId, x: null, y: null, clickCount: 1 })).toMatchObject(stopped);
  expect(await t.tool("click", point(120, 40))).toMatchObject(stopped);
  expect(await t.tool("click", point(30, 150)), "只看得到前幾個字").toMatchObject(stopped);
  expect(await t.tool("click", point(50, 220)), "iframe").toMatchObject(stopped);
  await t.tool("type_text", { elementId: t.id(null, "textbox"), text: "備註", credentialField: null, clearFirst: true });
  expect(await t.tool("press_key", { key: "Enter" }), "送出按鈕在畫面外").toMatchObject(stopped);
  expect((await t.click("付款說明")).action.status).toBe("succeeded");
  await expect.poll(() => received("fine")).toHaveLength(1);
  expect([...received("paid"), ...received("/paid")]).toEqual([]);
  check(t);
});

test("輸入：附加、取代、換行不送出、長文字、iframe 與 shadow root", { timeout: 90_000 }, async () => {
  const t = await open("/form"), type = (label: string | null, text: string, clearFirst = false) => t.tool("type_text", { elementId: t.view().elements.find((e) => (e.visibleLabel ?? e.value) === label)!.elementId, text, credentialField: null, clearFirst });
  const value = () => t.view().elements.filter((e) => e.role === "textbox").map((e) => e.value);
  await type("舊的", "加上");
  expect(value()[0]).toBe("舊的加上");
  await type("舊的加上", "新的", true);
  await type("內文", "一\n二");
  await type("內層", "裡面");
  await type("影子", "字".repeat(300));
  expect(value()).toEqual(["新的", "一\n二", "裡面", "字".repeat(300)]);
  expect(received("/sent")).toEqual([]);
  await type("新的", "", false);
  expect((await t.tool("press_key", { key: "Enter" })).action).toMatchObject({ target: { role: "textbox" }, status: "succeeded", urlAfter: expect.stringContaining("/sent?a=") });
  check(t);
});

test("下拉選單：點開後才有選項，選擇只觸發一次", { timeout: 60_000 }, async () => {
  const t = await open("/form"), select = () => t.view().elements.find((e) => e.role === "select")!, choose = (optionLabel: string) => t.tool("select_option", { elementId: select().elementId, optionLabel });
  expect(select().options).toBeNull();
  expect((await choose("北區")).toolResult.errorCode).toBe("option_not_found");
  const opened = await t.tool("click", { elementId: select().elementId, x: null, y: null, clickCount: 1 });
  expect(select()).toMatchObject({ options: ["請選擇", "北區", "停辦"], states: expect.arrayContaining(["expanded"]) });
  expect(opened.evidence!.state.openLayers).toEqual(["下拉選單"]);
  expect((await choose("停辦")).toolResult.errorCode).toBe("target_disabled");
  expect((await choose("北區")).action.status).toBe("succeeded");
  expect(select()).toMatchObject({ value: "北區", options: null });
  await expect.poll(() => received("change")).toEqual(["change:北區"]);
  check(t);
});

test("捲動：整頁、內層容器、到底之後沒有進展", { timeout: 60_000 }, async () => {
  const t = await open("/scroll"), scroll = (elementId: string | null, amountPx: number) => t.tool("scroll", { elementId, direction: "down", amountPx });
  expect((await scroll(t.id("清單"), 10)).action.progressResult).toBe("progress");
  expect((await scroll(null, 3200)).evidence!.scroll.y).toBe(700);
  expect((await scroll(null, 100)).action).toMatchObject({ progressResult: "no_progress", noProgressStreak: 1 });
  expect((await scroll(null, 300)).action.noProgressStreak).toBe(2);
  expect(await t.waitAndObserve()).toMatchObject({ toolResult: { ok: true, actionStatus: null, visibleChange: null } });
  expect(t.actions()).toHaveLength(4);
  check(t);
});

test("自己會變的畫面：時鐘與動畫不妨礙操作，也不算進展", { timeout: 120_000 }, async () => {
  for (const [path, allowed, times] of [["/spin", 0, 3], ["/ticker", 0, 3], ["/clock", 2, 5]] as const) {
    const t = await open(path), results: string[] = [];
    await t.waitAndObserve();
    // 模型每次思考至少要幾秒；時鐘在這段時間改變，才認得出是自己在動。
    for (let i = 0; i < times; i++) { await new Promise((resolve) => setTimeout(resolve, 1200)); results.push((await t.click("沒反應")).action.progressResult); }
    console.log(path, results.join(" "), "雜訊區數", t.log.evidence.map((e) => e.evidence.noiseRegionCount).join(","), "穩定", t.actions().map((a) => a.settled).join(","));
    expect(t.actions().filter((a) => !a.dispatched).length, path).toBeLessThanOrEqual(allowed);
    expect(results.at(-1), path).toBe("no_progress");
    check(t);
  }
});

test("停止：送出前取消就不送出", async () => {
  const t = await open("/second");
  expect((await t.tool("click", { elementId: t.id("按我"), x: null, y: null, clickCount: 1 }, { signal: AbortSignal.abort() })).action).toMatchObject({ status: "failed", dispatched: false, error: { code: "interrupted" } });
  await expect(t.act({ name: "click", input: { elementId: null, x: 1280, y: 5, clickCount: 1, reason: "超出畫面" } }, { modelTurn: 9 })).rejects.toThrow(TypeError);
  check(t);
});
