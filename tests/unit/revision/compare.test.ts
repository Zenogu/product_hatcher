import { expect, test, vi } from "vitest";
import { comparePages, launchProblems, previewLimits, selectPages, type Page, type Visitor } from "../../../src/server/revision/compare.ts";
import { PreviewPageError, type PreviewPage } from "../../../src/server/revision/wiring.ts";
import { fakePng } from "../../integration/revision/helpers.ts";

const BEFORE = "http://127.0.0.1:1", AFTER = "http://127.0.0.1:2", ENTRY: Page = { path: "index.html", role: "entry", planItemIds: [] };
type Fake = Partial<Omit<PreviewPage, "errors">> & { errors?: string[]; fail?: Error };

function visitor(before: Fake, after: Fake, over: Partial<Visitor> = {}) {
  const close = vi.fn(async () => {}), seen: string[] = [];
  const open: Visitor["open"] = async (url) => {
    const first = url.startsWith(BEFORE), { fail, errors = [], ...page } = first ? before : after;
    if (fail) throw fail;
    return { maxScrollY: 0, screenshot: async (y) => { seen.push(`${first ? "b" : "a"}${y}`); return fakePng("same"); }, requests: () => [], close, ...page, errors: () => errors };
  };
  return { close, seen, visitor: { open, url: (side, page) => `${side === "before" ? BEFORE : AFTER}/${page}`, signal: new AbortController().signal, ...over } satisfies Visitor };
}
async function compare(v: Visitor) {
  const saved: string[] = [];
  const [page] = await comparePages(v, [ENTRY], new Map(), "http://site.example/", async (_, side) => { saved.push(side); });
  return { page: page!, saved };
}
const at = (changes: Record<number, string>) => async (y: number) => fakePng(changes[y] ?? "same");

test("選頁：入口 → 改到的 HTML → 引用已改檔案的 HTML，最多 8 頁", () => {
  const css = '<link rel="stylesheet" href="s.css">', site: Record<string, string> = { "index.html": "x", "z.html": "改到", "s.css": "", "other.html": "無關" };
  for (let i = 1; i <= 8; i++) site[`p${i}.html`] = css;
  const { pages, omittedPages } = selectPages("index.html", new Map(Object.entries(site)), new Set(Object.keys(site)), [{ path: "s.css", planItemIds: ["pit_b", "pit_a"] }, { path: "z.html", planItemIds: ["pit_z"] }]);
  expect(pages.map((p) => p.path)).toEqual(["index.html", "z.html", "p1.html", "p2.html", "p3.html", "p4.html", "p5.html", "p6.html"]);
  expect(omittedPages).toEqual(["p7.html", "p8.html"]);
  expect(pages.slice(0, 3)).toEqual([
    { path: "index.html", role: "entry", planItemIds: [] }, { path: "z.html", role: "affected", planItemIds: ["pit_z"] }, { path: "p1.html", role: "affected", planItemIds: ["pit_a", "pit_b"] },
  ]);
});

test("相同就保存頁首；不同就保存第一個有差異的位置，前後共用", async () => {
  const same = visitor({ maxScrollY: 9000 }, { maxScrollY: 9000 }), result = await compare(same.visitor);
  expect(result.page).toMatchObject({ visualChange: "same", scroll: { x: 0, y: 0 } });
  expect(result.saved).toEqual(["before", "after"]);
  expect(same.seen.filter((x) => x.startsWith("a"))).toEqual(["a0", "a800", "a1600", "a2400", "a3200"]);
  expect(same.close).toHaveBeenCalledTimes(2);
  const { page } = await compare(visitor({ maxScrollY: 3000 }, { maxScrollY: 3000, screenshot: at({ 1600: "x", 2400: "y" }) }).visitor);
  expect(page).toMatchObject({ visualChange: "changed", scroll: { x: 0, y: 1600 } });
});

test("頁面長度不同時，只比兩邊都捲得到的位置", async () => {
  const v = visitor({ maxScrollY: 1000 }, { maxScrollY: 5000 });
  await compare(v.visitor);
  expect(v.seen.filter((x) => x.startsWith("a"))).toEqual(["a0", "a800", "a1000"]);
});

test("拍不到的一邊寫原因，另一邊照常保存，不放替代圖", async () => {
  for (const reason of ["load_failed", "capture_timeout", "left_preview", "browser_error"] as const) {
    const { page, saved } = await compare(visitor({}, { fail: new PreviewPageError(reason) }).visitor);
    expect(page).toMatchObject({ visualChange: "not_comparable", scroll: { y: 0 }, before: { status: "captured" }, after: { status: "failed", reason } });
    expect(saved).toEqual(["before"]);
  }
  const broken = await compare(visitor({ fail: new Error("壞了") }, { screenshot: async () => fakePng("x", 800, 600) }).visitor);
  expect(broken.page).toMatchObject({ before: { reason: "browser_error" }, after: { reason: "browser_error" } });
  // 頁首相同，往下捲時才失敗：留下另一邊的頁首
  const leave = async (y: number) => { if (y) throw new PreviewPageError("left_preview"); return fakePng("same"); };
  const later = await compare(visitor({ maxScrollY: 900 }, { maxScrollY: 900, screenshot: leave }).visitor);
  expect(later.page).toMatchObject({ visualChange: "not_comparable", scroll: { y: 0 }, before: { status: "captured" }, after: { reason: "left_preview" } });
});

test("瀏覽器沒有回應時逾時，不會一直等；產品關閉時直接中止", async () => {
  const hang = () => new Promise<never>(() => {});
  expect((await compare(visitor({}, { screenshot: hang }, { timeoutMs: 40 }).visitor)).page.after).toEqual({ status: "failed", reason: "capture_timeout" });
  const stop = new AbortController(), work = compare(visitor({}, { screenshot: hang }, { signal: stop.signal }).visitor);
  stop.abort(new Error("關閉"));
  await expect(work).rejects.toThrow("關閉");
});

test("launch：只算新增的錯誤，忽略兩個預覽位址的不同；入口頁一定要打得開", async () => {
  const run = (before: Fake, after: Fake, page = ENTRY) => launchProblems(visitor(before, after).visitor, [page]), affected: Page = { ...ENTRY, path: "b.html", role: "affected" };
  expect(await run({ errors: [`x at ${BEFORE}/a.js`] }, { errors: [`x at ${AFTER}/a.js`] })).toEqual([]);
  expect(await run({ errors: ["x"] }, { errors: ["x", "y", "y"] })).toHaveLength(1);
  const failed = { fail: new PreviewPageError("load_failed") }, left = { fail: new PreviewPageError("left_preview") };
  expect(await run({}, failed)).toHaveLength(1);
  expect(await run(failed, failed)).toHaveLength(1);
  expect(await run(left, left)).toEqual([]);
  expect(await run(failed, failed, affected)).toEqual([]);
  expect(await run({}, left, affected)).toHaveLength(1);
});

test("預覽限制：只算影響功能的請求與寫死的正式網址", () => {
  const limits = (requests: [string, string, "ok" | "failed" | "blocked"][], links: string[] = []) =>
    previewLimits(requests.map(([url, resourceType, outcome]) => ({ url, resourceType, outcome })), links, AFTER, "https://www.site.example/");
  expect(limits([["https://cdn.example/a.woff", "font", "failed"], ["data:,x", "fetch", "ok"], [`${AFTER}/a.json`, "fetch", "ok"], [`${AFTER}/no.png`, "image", "failed"]])).toEqual([]);
  expect(limits([["https://api.example/x", "fetch", "ok"]])).toEqual(["external_request"]);
  expect(limits([["https://api.example/x", "ping", "blocked"]])).toEqual(["external_request"]);
  expect(limits([[`${AFTER}/data.json`, "fetch", "failed"], ["http://site.example/api", "xhr", "failed"]])).toEqual(["local_request_missing", "site_link"]);
  expect(limits([], ["http://site.example/about"])).toEqual(["site_link"]);
});
