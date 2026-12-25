// 靜態修改的前後截圖：開啟本機預覽的一頁，只看、不操作（static-change.md「怎麼拍才公平」、ADR-0002、ADR-0004）。
import type { Request } from "playwright";
import { isProductAddress } from "../../shared/derive.ts";
import type { PageComparison } from "../../shared/generated/change.schema.d.ts";
import { BrowserError, StepTimeout } from "./errors.ts";
import { isLocalAddress } from "./gate.ts";
import { createEngine } from "./session.ts";

export type CaptureFailure = Extract<PageComparison["before"], { status: "failed" }>["reason"];
/** 頁面打不開、逾時、離開預覽或瀏覽器錯誤。 */
export class PreviewPageError extends Error {
  readonly reason: CaptureFailure;
  constructor(reason: CaptureFailure, options?: ErrorOptions) { super(reason, options); this.name = "PreviewPageError"; this.reason = reason; }
}
export type PreviewRequest = {
  url: string;
  /** Playwright 的 resourceType()，例如 document、fetch、image；被擋下的 fetch() 會記為 xhr，瀏覽器攔截時不分兩者。 */
  resourceType: string;
  /** failed：連不上或回應 4xx、5xx；blocked：被這裡擋下。網頁自己取消的請求算 ok。 */
  outcome: "ok" | "failed" | "blocked";
};
export type PreviewPage = {
  maxScrollY: number;
  /** 捲到指定位置，等畫面穩定後拍下視窗；1280×800 的 PNG。 */
  screenshot(scrollY: number): Promise<Buffer>;
  errors(): readonly string[];
  requests(): readonly PreviewRequest[];
  close(): Promise<void>;
};

/** blockedPorts：4310～4312 以外要另外封鎖的本機埠；url 自己的埠若是 4311 或 4312 才放行，另一個仍封鎖。 */
export async function openPreviewPage(url: string, { signal, blockedPorts = [], navigationTimeoutMs }: { signal: AbortSignal; blockedPorts?: readonly number[]; navigationTimeoutMs?: number }): Promise<PreviewPage> {
  signal.throwIfAborted();
  const own = new URL(url), port = Number(own.port);
  if (own.origin !== `http://127.0.0.1:${port}` || port === 4310 || blockedPorts.includes(port)) throw new PreviewPageError("load_failed");
  const requests: PreviewRequest[] = [], errors: string[] = [];
  let left = false, leave!: (error: PreviewPageError) => void;
  // 載入途中的換頁被擋下後，瀏覽器不會回報載入完成；知道離開預覽就立刻結束，不等到時限。
  const leaving = new Promise<never>((_, reject) => { leave = reject; });
  leaving.catch(() => {});
  const block = (request: Pick<PreviewRequest, "url" | "resourceType">) => { requests.push({ ...request, outcome: "blocked" }); return false; };
  const forbidden = (target: URL) => (isProductAddress(target.href.replace(/^ws/, "http")) || (blockedPorts.includes(Number(target.port)) && (target.hostname === "localhost" || isLocalAddress(target.hostname.replace(/^\[|\]$/g, "")))));
  const failure = (error: unknown): unknown => (signal.aborted ? signal.reason : error instanceof PreviewPageError ? error : new PreviewPageError(left ? "left_preview" : error instanceof BrowserError && error.cause instanceof StepTimeout ? "capture_timeout" : "browser_error", { cause: error }));

  let engine: Awaited<ReturnType<typeof createEngine>>;
  try {
    engine = await createEngine({ signal, blockedPorts, dialogs: "dismiss", still: true, ...(navigationTimeoutMs && { navigationTimeoutMs }), ...([4311, 4312].includes(port) && { previewPort: port }), allow: { every: true, check({ url: address, method, resourceType, mainFrame }) {
      const target = URL.parse(address), request = { url: address, resourceType };
      if (!target || target.origin === own.origin || !/^https?:$/.test(target.protocol)) return true;
      if (mainFrame) { left = true; leave(new PreviewPageError("left_preview")); return block(request); }
      return (!forbidden(target) && ["GET", "HEAD"].includes(method)) || block(request);
    } } });
  } catch (error) { throw failure(error); }

  try {
    const { page } = engine.current();
    page.on("pageerror", (error) => errors.push(error.message));
    // 被擋下的請求已經記過；其餘等到有結果才記，每個請求一筆。
    const recorded = new Set<Request>();
    const record = (r: Request, outcome: PreviewRequest["outcome"]) => { if (!recorded.has(r)) { recorded.add(r); requests.push({ url: r.url(), resourceType: r.resourceType(), outcome }); } };
    // 收到錯誤狀態就記為失敗：網頁不讀取內容時，瀏覽器不會送出「請求結束」。
    page.on("response", (response) => { if (response.status() >= 400) record(response.request(), "failed"); });
    page.on("requestfinished", (r) => record(r, "ok"));
    page.on("requestfailed", (r) => {
      const reason = r.failure()?.errorText ?? "";
      if (!reason.includes("ERR_BLOCKED_BY_CLIENT") && !requests.some((x) => x.outcome === "blocked" && x.url === r.url())) record(r, reason.includes("ERR_ABORTED") ? "ok" : "failed");
    });
    // WebSocket 可以寫入資料，所以只允許連到預覽自己。
    await engine.context.routeWebSocket((address) => address.host !== own.host, (socket) => { block({ url: socket.url(), resourceType: "websocket" }); void socket.close(); });

    const opening = engine.open(url);
    opening.catch(() => {});
    const { observation } = await Promise.race([opening, leaving]);
    if (left) throw new PreviewPageError("left_preview");
    const status = engine.current().main?.status;
    if (!observation || (status !== undefined && status >= 400)) throw new PreviewPageError(engine.timedOut() ? "capture_timeout" : "load_failed");
    const stay = () => { if (left || URL.parse(page.url())?.origin !== own.origin) throw new PreviewPageError("left_preview"); };
    stay();
    return {
      maxScrollY: await engine.step("height", page.evaluate(() => Math.max(0, (document.scrollingElement ?? document.documentElement).scrollHeight - innerHeight))),
      async screenshot(scrollY) {
        try {
          await engine.step("scroll", page.evaluate((top) => scrollTo({ left: 0, top, behavior: "instant" }), scrollY));
          await engine.look();
          stay();
          const png = await engine.step("screenshot", page.screenshot({ animations: "disabled", caret: "hide", scale: "css" }));
          stay();
          return png;
        } catch (error) { throw failure(error); }
      },
      errors: () => [...errors], requests: () => [...requests], close: engine.close,
    };
  } catch (error) {
    await engine.close();
    throw failure(error);
  }
}
