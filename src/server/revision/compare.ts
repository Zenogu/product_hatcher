// 選出要看的頁面、在前後兩個預覽開啟、比較錯誤與截圖。不使用 Claude，也不操作頁面。
import { randomUUID } from "node:crypto";
import { sameSite, sha256 } from "../../shared/derive.ts";
import type { PageComparison, Revision } from "../../shared/generated/change.schema.d.ts";
import { absoluteLinks, pageAssets, type Texts } from "./inspect.ts";
import type { Side } from "./preview.ts";
import { PreviewPageError, type CaptureFailure, type OpenPreviewPage, type PreviewPage, type PreviewRequest } from "./wiring.ts";

const MAX_PAGES = 8, SCROLL_STEP = 800, MAX_POSITIONS = 5;
const VIEWPORT = { width: 1280, height: 800, deviceScaleFactor: 1 } as const;
/** 開啟一頁加上全部截圖的上限；瀏覽器函式沒有回應時也不會一直等。 */
export const PAGE_TIMEOUT_MS = 120_000;

export type Page = { path: string; role: PageComparison["role"]; planItemIds: string[] };
type Changed = Pick<Revision["files"][number], "path" | "planItemIds">;

/** 入口頁一定列入；其次是改到的 HTML，再來是引用了已改檔案的 HTML，各依路徑排序，最多 8 頁。 */
export function selectPages(entryHtml: string, texts: Texts, files: ReadonlySet<string>, changed: readonly Changed[]): { pages: Page[]; omittedPages: string[] } {
  const affecting = new Map([...pageAssets(texts, files)].map(([page, assets]) => [page, changed.filter((f) => assets.has(f.path))]));
  const itemsOf = (page: string) => [...new Set((affecting.get(page) ?? []).flatMap((f) => f.planItemIds))].sort();
  const isEdited = (page: string) => changed.some((f) => f.path === page);
  const affected = [...affecting].filter(([page, by]) => page !== entryHtml && by.length).map(([page]) => page).sort((a, b) => Number(isEdited(b)) - Number(isEdited(a)) || (a < b ? -1 : 1));
  const pages = [entryHtml, ...affected].map((path, i): Page => ({ path, role: i ? "affected" : "entry", planItemIds: itemsOf(path) }));
  return { pages: pages.slice(0, MAX_PAGES), omittedPages: pages.slice(MAX_PAGES).map((p) => p.path) };
}

const reasonOf = (error: unknown): CaptureFailure => (error instanceof PreviewPageError ? error.reason : "browser_error");

export type Visitor = {
  open: OpenPreviewPage;
  url: (side: Side, page: string) => string;
  /** 產品關閉時取消。 */
  signal: AbortSignal;
  timeoutMs?: number;
};
type Visit = { page: PreviewPage | null; failure: CaptureFailure | null };

/** 同時開啟前後兩頁，交給 work，最後一定關閉。逾時以 capture_timeout 結束。 */
async function visitBoth<R>({ open, url, signal, timeoutMs = PAGE_TIMEOUT_MS }: Visitor, path: string, work: (sides: Record<Side, Visit>, step: <V>(side: Side, act: (page: PreviewPage) => Promise<V>) => Promise<V | null>) => Promise<R>): Promise<R> {
  signal.throwIfAborted();
  const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(new PreviewPageError("capture_timeout")), timeoutMs);
  const stop = AbortSignal.any([signal, timeout.signal]);
  const stopped = new Promise<never>((_, reject) => { stop.addEventListener("abort", () => reject(stop.reason), { once: true }); });
  stopped.catch(() => {});
  const opening: Promise<PreviewPage>[] = [];
  const sides: Record<Side, Visit> = { before: { page: null, failure: null }, after: { page: null, failure: null } };
  const step = async <V,>(side: Side, act: (page: PreviewPage) => Promise<V>): Promise<V | null> => {
    const visit = sides[side];
    if (!visit.page || visit.failure) return null;
    try { return await Promise.race([act(visit.page), stopped]); } catch (error) { visit.failure = reasonOf(error); return null; }
  };
  try {
    await Promise.all((["before", "after"] as const).map(async (side) => {
      try {
        const opened = (async () => open(url(side, path), { signal: stop }))();
        opening.push(opened);
        sides[side].page = await Promise.race([opened, stopped]);
      } catch (error) { sides[side].failure = reasonOf(error); }
    }));
    const result = await work(sides, step);
    signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    // 逾時後才開好的頁面也要關閉，但不等沒有回應的瀏覽器。
    const closing = Promise.all(opening.map((x) => x.then((page) => page.close()).catch(() => {})));
    await Promise.race([closing, new Promise((resolve) => { setTimeout(resolve, 5000).unref(); })]);
  }
}

// ---- launch 檢查 ----
const FAILURE_TEXT: Record<CaptureFailure, string> = { load_failed: "打不開", capture_timeout: "等太久沒有完成", left_preview: "自動離開了預覽", browser_error: "讓測試瀏覽器發生錯誤" };

/** 回傳修改後新增的問題；空陣列代表通過。入口頁必須真的打得開。 */
export async function launchProblems(visitor: Visitor, pages: readonly Page[]): Promise<string[]> {
  const problems: string[] = [], origins = (["before", "after"] as const).map((side) => new URL(visitor.url(side, "x")).origin);
  const plain = (text: string) => origins.reduce((out, origin) => out.replaceAll(origin, ""), text);
  for (const { path, role } of pages) {
    problems.push(...await visitBoth(visitor, path, async ({ before, after }) => {
      if (after.failure) {
        const same = after.failure === before.failure && (role === "affected" || !["load_failed", "browser_error"].includes(after.failure));
        return same ? [] : [`${path} ${FAILURE_TEXT[after.failure]}`];
      }
      const known = new Set(before.page?.errors().map(plain));
      return [...new Set(after.page!.errors().map(plain))].filter((x) => !known.has(x)).map((x) => `${path} 出現新的程式錯誤：${x.slice(0, 200)}`);
    }));
  }
  return problems;
}

// ---- 截圖 ----
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function checkPng(data: Buffer): Buffer {
  if (data.length < 24 || !PNG.equals(data.subarray(0, 8)) || data.readUInt32BE(16) !== VIEWPORT.width || data.readUInt32BE(20) !== VIEWPORT.height) throw new Error("截圖尺寸不對");
  return data;
}

const FUNCTIONAL = new Set(["document", "xhr", "fetch", "eventsource", "websocket"]);
/** 只算影響功能的請求與寫死的正式網址；字型與圖片不算。 */
export function previewLimits(requests: readonly PreviewRequest[], links: readonly string[], previewOrigin: string, projectUrl: string): PageComparison["previewLimits"] {
  const found = new Set<PageComparison["previewLimits"][number]>(links.some((x) => sameSite(x, projectUrl)) ? ["site_link"] : []);
  for (const { url, resourceType, outcome } of requests) {
    const target = URL.parse(url), functional = FUNCTIONAL.has(resourceType);
    if (!target || !/^(https?|wss?):$/.test(target.protocol) || !(functional || outcome === "blocked")) continue;
    if (target.origin === previewOrigin) { if (outcome !== "ok") found.add("local_request_missing"); }
    else found.add(sameSite(url, projectUrl) ? "site_link" : "external_request");
  }
  return (["external_request", "local_request_missing", "site_link"] as const).filter((x) => found.has(x));
}

type Shot = { png: Buffer; capturedAt: string };
type SaveShot = (comparisonId: string, side: Side, png: Buffer) => Promise<void>;

/** 前後在同一個捲動位置比較，保存第一個有差異的位置；都相同就保存頁首。 */
export async function comparePages(visitor: Visitor, pages: readonly Page[], texts: Texts, projectUrl: string, save: SaveShot): Promise<PageComparison[]> {
  const out: PageComparison[] = [];
  for (const { path, role, planItemIds } of pages) {
    const comparisonId = `cmp_${randomUUID()}`;
    const result = await visitBoth(visitor, path, async (sides, step) => {
      const shoot = async (y: number): Promise<Record<Side, Shot | null>> => {
        const one = (side: Side) => step(side, async (page) => ({ png: checkPng(await page.screenshot(y)), capturedAt: new Date().toISOString() }));
        const [before, after] = await Promise.all([one("before"), one("after")]);
        return { before, after };
      };
      const top = await shoot(0);
      let chosen = { y: 0, ...top };
      if (top.before && top.after && top.before.png.equals(top.after.png)) {
        // 兩邊都捲得到的位置才能比較；最後一個位置是較短那一頁的底部。
        const end = Math.floor(Math.min(sides.before.page!.maxScrollY, sides.after.page!.maxScrollY));
        for (let i = 1; i < MAX_POSITIONS && (i - 1) * SCROLL_STEP < end; i++) {
          const y = Math.min(i * SCROLL_STEP, end), shots = await shoot(y);
          if (!shots.before || !shots.after) { chosen = { y: 0, before: sides.before.failure ? null : top.before, after: sides.after.failure ? null : top.after }; break; }
          if (!shots.before.png.equals(shots.after.png)) { chosen = { y, ...shots }; break; }
        }
      }
      const limits = previewLimits(sides.after.page?.requests() ?? [], absoluteLinks(texts.get(path) ?? ""), new URL(visitor.url("after", path)).origin, projectUrl);
      return { chosen, limits, failures: { before: sides.before.failure, after: sides.after.failure } };
    });
    const { chosen, limits, failures } = result;
    const record = async (side: Side): Promise<PageComparison["before"]> => {
      const shot = chosen[side];
      if (!shot) return { status: "failed", reason: failures[side] ?? "browser_error" };
      await save(comparisonId, side, shot.png);
      return { status: "captured", resourcePath: `captures/${comparisonId}-${side}.png`, sha256: sha256(shot.png), byteLength: shot.png.length, capturedAt: shot.capturedAt };
    };
    const before = await record("before"), after = await record("after");
    const visualChange = !chosen.before || !chosen.after ? "not_comparable" : chosen.before.png.equals(chosen.after.png) ? "same" : "changed";
    out.push({ comparisonId, pagePath: path, role, planItemIds, viewport: VIEWPORT, scroll: { x: 0, y: chosen.y }, visualChange, before, after, previewLimits: limits });
  }
  return out;
}
