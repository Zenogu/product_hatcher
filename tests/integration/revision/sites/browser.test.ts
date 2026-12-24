// 0003「留待實測」T22 的兩項：自製靜態網站的網址對應，以及預覽中各種請求實際連到哪裡。真正的預覽伺服器與瀏覽器，不連外部網站。
import { join } from "node:path";
import { afterAll, expect, onTestFinished, test, vi } from "vitest";
import { createTaskBrowser, openPreviewPage } from "../../../../src/server/browser/index.ts";
import { comparePages, previewLimits } from "../../../../src/server/revision/compare.ts";
import { absoluteLinks } from "../../../../src/server/revision/inspect.ts";
import { createPreview } from "../../../../src/server/revision/preview.ts";
import { scan } from "../../../../src/server/revision/scan.ts";
import { effectiveOrigins, previewPage, PREVIEW_ORIGIN } from "../../../../src/shared/derive.ts";
import { ownBrowsers, serve } from "../../browser/support.ts";
import { tempDir } from "../../server/helpers.ts";
import { writeSite } from "../helpers.ts";

const LONG = { timeout: 240_000 };
// 程序被結束後，Windows 可能還會列出一小段時間。
afterAll(async () => { await vi.waitFor(async () => expect(await ownBrowsers(), "殘留的 Chromium 程序").toEqual([]), { timeout: 20_000, interval: 500 }); }, 120_000);

const page = (body: string, head = "") => `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>測試站</title><link rel="icon" href="data:,">${head}</head><body>${body}</body></html>`;
async function preview(files: Record<string, string>) {
  const dir = writeSite(join(tempDir(), "site"), files), root = { dir, only: null }, state = await scan(root);
  if (state.status !== "ok") throw new Error("應該可以讀");
  const server = createPreview({ before: 0, after: 0 });
  onTestFinished(() => server.close());
  await server.start();
  server.mount("after", { root, manifest: state.manifest });
  return { origin: server.origin("after"), paths: new Set(state.manifest.map((f) => f.path)) };
}

// ---- 網址對應 ----
const MANY = { "index.html": page("首頁"), "about.html": page("關於"), "docs/index.html": page("說明"), "docs/guide.html": page("指南"), "活動 表.html": page("活動"), "files/a.pdf": "pdf" };
type Row = [url: string, file: string | null];
const SITES: { name: string; project: string; entry: string; files: Record<string, string>; rows: Row[] }[] = [
  { name: "多頁，放在網站根目錄", project: "https://site.test/", entry: "index.html", files: MANY, rows: [
    ["https://site.test/", "index.html"], ["https://site.test/index.html", "index.html"], ["http://www.site.test/about.html", "about.html"], ["https://site.test/about", "about.html"], ["https://site.test/about?from=home#team", "about.html"],
    ["https://site.test/docs/", "docs/index.html"], ["https://site.test/docs", "docs/index.html"], ["https://site.test/docs/guide.html", "docs/guide.html"], ["https://site.test/%E6%B4%BB%E5%8B%95%20%E8%A1%A8.html", "活動 表.html"],
    ["https://site.test/About.html", null], ["https://site.test/files/a.pdf", null], ["https://site.test/none", null], ["https://shop.site.test/", null], ["https://site.test/about/", null],
  ] },
  { name: "放在子資料夾，原始碼就是那個資料夾", project: "https://site.test/lib/", entry: "index.html", files: MANY, rows: [
    ["https://site.test/lib/", "index.html"], ["https://site.test/lib/docs/guide.html", "docs/guide.html"], ["https://site.test/lib/about", "about.html"], ["https://site.test/lib", null], ["https://site.test/", null], ["https://site.test/other/about.html", null],
  ] },
  { name: "放在子資料夾，原始碼是整個網站", project: "https://site.test/lib/", entry: "lib/index.html", files: { "index.html": page("總站"), "lib/index.html": page("圖書館"), "lib/hours.html": page("時間") }, rows: [
    ["https://site.test/lib/", "lib/index.html"], ["https://site.test/lib/hours.html", "lib/hours.html"], ["https://site.test/", null],
  ] },
  { name: "專案網址是某一頁", project: "https://site.test/home.html", entry: "home.html", files: { "home.html": page("首頁"), "about.html": page("關於") }, rows: [
    ["https://site.test/home.html", "home.html"], ["https://site.test/about.html", "about.html"], ["https://site.test/", null],
  ] },
  { name: "單頁應用", project: "https://site.test/", entry: "index.html", files: { "index.html": page("單頁") }, rows: [
    ["https://site.test/#/events/1", "index.html"], ["https://site.test/?tab=a#/events", "index.html"], ["https://site.test/events/1", null],
  ] },
];
test.each(SITES)("網址對應：$name", async ({ project, entry, files, rows }) => {
  const { origin, paths } = await preview(files);
  for (const [url, file] of rows) {
    const mapped = previewPage(url, { projectUrl: project, entryHtml: entry, files: paths });
    expect(mapped?.pagePath ?? null, url).toBe(file);
    if (!mapped || !file) continue;
    expect(new URL(mapped.url).search + new URL(mapped.url).hash, url).toBe(new URL(url).search + new URL(url).hash);
    // 預覽伺服器真的回同一個檔案，不只是算出來相同。
    const response = await fetch(mapped.url.replace(PREVIEW_ORIGIN, origin));
    expect([response.status, await response.text()], url).toEqual([200, files[file]]);
  }
});

// ---- 請求 ----
/** 正式網站與另一個外部網站，都只在本機；記下誰真的收到請求。 */
async function outside() {
  const got: string[] = [];
  const site = (name: string) => serve((request, response) => {
    got.push(`${name} ${request.url}`);
    const type = request.url!.endsWith(".css") ? "text/css" : request.url!.endsWith(".js") ? "text/javascript" : request.url!.endsWith(".json") ? "application/json" : "text/html";
    response.writeHead(200, { "content-type": type, "access-control-allow-origin": "*" }).end(type === "text/css" ? "h1 { color: rgb(1, 2, 3) }" : type === "text/javascript" ? "document.title = '正式網站的程式'" : type === "application/json" ? "[]" : page("舊版"));
  });
  const [official, other] = await Promise.all([site("正式"), site("外部")]);
  onTestFinished(async () => { await Promise.all([official.close(), other.close()]); });
  return { got, official: `http://127.0.0.1:${official.port}`, other: `http://localhost:${other.port}` };
}
type World = Awaited<ReturnType<typeof outside>>;

/** 同一個站用兩種方式各開一次：拍前後截圖的瀏覽器、執行測試的瀏覽器。click：載入後再按哪一個。 */
async function visit(world: World, files: Record<string, string>, { hash = "", click }: { hash?: string; click?: string } = {}) {
  const { origin } = await preview(files), url = `${origin}/index.html${hash}`, projectUrl = `${world.official}/`;
  const shot = await openPreviewPage(url, { signal: new AbortController().signal });
  await shot.screenshot(0);
  const capture = { got: world.got.splice(0).sort(), limits: previewLimits(shot.requests(), absoluteLinks(files["index.html"]!), origin, projectUrl) };
  await shot.close();

  // 型別只允許契約的 4312；這裡用臨時埠，才不會和其他測試搶同一個埠。
  const browser = await createTaskBrowser({ previewPort: Number(new URL(origin).port) as 4312, limits: { actionTimeoutMs: 30_000, navigationTimeoutMs: 60_000, settleTimeoutMs: 5000, noiseSampleIntervalMs: 200 } });
  try {
    const target = { kind: "revision", previewOrigin: origin } as unknown as Parameters<typeof effectiveOrigins>[1];
    const task = await browser.start({
      runId: "run_a", personaId: "per_01", taskId: "tsk_01", attemptId: "att_a", startUrl: url, origins: effectiveOrigins([world.official], target, projectUrl), siteUrl: projectUrl,
      stopBoundaries: [], credential: null, redact: String, recorder: { evidence: async () => {}, action: async () => {} },
    });
    let last = task.started.evidence!;
    if (click) {
      const { elementId } = task.started.observation!.elements.find((e) => e.visibleLabel === click)!;
      last = (await task.act({ name: "click", input: { elementId, x: null, y: null, clickCount: 1, reason: "試試看" } }, { modelTurn: 1 })).evidence!;
    }
    return { capture, test: { got: world.got.splice(0).sort(), limits: task.previewLimits() }, path: last.url.replace(origin, ""), title: last.pageTitle, text: last.visibleText };
  } finally { await browser.close(); }
}

test("相對與根目錄連結、本機 JSON、hash 路由：都留在預覽，沒有任何限制", LONG, async () => {
  const world = await outside(), nothing = { got: [], limits: [] };
  const files = {
    "index.html": page('<h1>首頁</h1><p id="list"></p><a href="docs/guide.html">指南</a><a href="/about.html">關於</a><script src="/app.js"></script>', '<link rel="stylesheet" href="css/site.css">'),
    "docs/guide.html": page('<p>指南內容</p><a href="../index.html">回首頁</a>'), "about.html": page("<p>關於內容</p>"), "css/site.css": "h1 { color: green }",
    "app.js": "fetch('data/books.json').then((r) => r.json()).then((x) => { document.querySelector('#list').textContent = x.join('、'); });", "data/books.json": '["海邊的一天"]',
  };
  const guide = await visit(world, files, { click: "指南" }), about = await visit(world, files, { click: "關於" });
  expect([guide.capture, guide.test, guide.path, about.path]).toEqual([nothing, nothing, "/docs/guide.html", "/about.html"]);
  expect(guide.text).toContain("指南內容");

  const spa = { "index.html": page('<a href="#/events">活動</a><p id="view"></p><script src="app.js"></script>'), "app.js": "const show = () => { document.querySelector('#view').textContent = location.hash === '#/events' ? '活動清單' : '起點'; }; addEventListener('hashchange', show); show();" };
  const clicked = await visit(world, spa, { click: "活動" }), direct = await visit(world, spa, { hash: "#/events" });
  expect([clicked.capture, clicked.test, clicked.path]).toEqual([nothing, nothing, "/index.html#/events"]);
  for (const { text } of [clicked, direct]) expect(text).toContain("活動清單");
});

test("寫死正式網址的連結：擋下並記為 site_link，正式網站沒有收到請求", LONG, async () => {
  const world = await outside(), result = await visit(world, { "index.html": page(`<h1>新版</h1><a href="${world.official}/about.html">關於</a>`), "about.html": page("新版的關於") }, { click: "關於" });
  expect(result).toMatchObject({ capture: { got: [], limits: ["site_link"] }, test: { got: [], limits: ["site_link"] } });
  expect(result.text).not.toContain("舊版");
});

test("外部字型與圖片：照常載入，不列為限制", LONG, async () => {
  const world = await outside(), { other } = world;
  const result = await visit(world, { "index.html": page(`<p>內容</p><img src="${other}/a.png" alt="">`, `<style>@font-face { font-family: x; src: url(${other}/x.woff2) } p { font-family: x }</style>`) });
  const got = ["外部 /a.png", "外部 /x.woff2"];
  expect([result.capture, result.test]).toEqual([{ got, limits: [] }, { got, limits: [] }]);
});

test("外部與寫死正式網址的資料請求：會連過去，並記為限制", LONG, async () => {
  const world = await outside(), result = await visit(world, { "index.html": page(`<p>內容</p><script>fetch('${world.other}/a.json'); fetch('${world.official}/b.json'); fetch('/none.json').then((r) => r.text());</script>`) });
  const both = { got: ["外部 /a.json", "正式 /b.json"], limits: ["external_request", "local_request_missing", "site_link"] };
  expect([result.capture, result.test]).toEqual([both, both]);
  // 網頁不讀 404 的內容時，瀏覽器不會回報請求結束；兩邊仍都要記到。
  const unread = await visit(world, { "index.html": page("<p>內容</p><script>fetch('/none.json');</script>") });
  expect([unread.capture.limits, unread.test.limits]).toEqual([["local_request_missing"], ["local_request_missing"]]);
});

test("自己會變動的頁面：樣式動畫不影響對照；一直變的時鐘即使沒有修改也會顯示「畫面有改變」", LONG, async () => {
  const compare = async (html: string) => {
    const [before, after] = await Promise.all([preview({ "index.html": html }), preview({ "index.html": html })]);
    const [result] = await comparePages({ open: openPreviewPage, signal: new AbortController().signal, url: (side, path) => `${{ before, after }[side].origin}/${path}` }, [{ path: "index.html", role: "entry", planItemIds: [] }], new Map([["index.html", html]]), "https://site.test/", async () => {});
    return result!.visualChange;
  };
  expect(await compare(page("<h1>輪播</h1>", "<style>@keyframes move { to { margin-left: 400px } } h1 { animation: move 1s infinite alternate }</style>"))).toBe("same");
  expect(await compare(page('<h1 id="t"></h1><script>setInterval(() => { document.querySelector("#t").textContent = performance.timeOrigin + performance.now(); }, 20)</script>'))).toBe("changed");
});

test("寫死正式網址的樣式、程式與圖片：目前會載入正式網站的舊檔，而且沒有提醒", LONG, async () => {
  const world = await outside(), { official } = world;
  const result = await visit(world, { "index.html": page(`<h1>新版</h1><img src="${official}/logo.png" alt=""><script src="${official}/app.js"></script>`, `<link rel="stylesheet" href="${official}/style.css">`) });
  const got = ["正式 /app.js", "正式 /logo.png", "正式 /style.css"];
  // 記錄現況（0003 的已知限制），不是期望的規則；決定改法後要一起更新。
  expect([result.capture, result.test, result.title]).toEqual([{ got, limits: [] }, { got, limits: [] }, "正式網站的程式"]);
});

test("放在子資料夾、連結從網域根目錄寫起：選那個資料夾會缺檔，選整個網站才完整", LONG, async () => {
  const world = await outside(), index = page('<p id="x">內容</p><a href="/lib/hours.html">時間</a><script src="/lib/app.js"></script>'), app = "document.querySelector('#x').textContent = '程式有執行';", hours = page("九點開門");
  const part = await visit(world, { "index.html": index, "app.js": app, "hours.html": hours }, { click: "時間" });
  expect(part.test.limits).toEqual(["local_request_missing"]);
  expect(part.text).not.toContain("九點開門");
  const { origin } = await preview({ "lib/index.html": index, "lib/app.js": app, "lib/hours.html": hours }), shot = await openPreviewPage(`${origin}/lib/index.html`, { signal: new AbortController().signal });
  onTestFinished(() => shot.close());
  expect(shot.requests().map((r) => [new URL(r.url).pathname, r.outcome])).toEqual(expect.arrayContaining([["/lib/index.html", "ok"], ["/lib/app.js", "ok"]]));
  expect((await fetch(`${origin}/lib/hours.html`)).status).toBe(200);
});
