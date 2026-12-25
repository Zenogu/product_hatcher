// 測修改版時，任務實際遇到的預覽限制（static-change.md「預覽做不到的事」）。分類與開始前的檢查 revision/compare.ts 相同。
import type { BrowserContext, Page } from "playwright";
import { sameSite } from "../../shared/derive.ts";
import type { PageComparison } from "../../shared/generated/change.schema.d.ts";

export type EncounteredLimit = PageComparison["previewLimits"][number];
const ORDER = ["external_request", "local_request_missing", "site_link"] as const satisfies readonly EncounteredLimit[];
/** 影響功能的請求：資料請求、送出表單與換頁；字型與圖片不算。 */
const FUNCTIONAL = new Set(["document", "xhr", "fetch", "eventsource", "websocket"]);

export function createLimits(previewOrigin: string) {
  const found = new Set<EncounteredLimit>();
  let siteUrl: string | undefined;
  function outside(address: string): void {
    const target = URL.parse(address);
    if (!target || !/^(https?|wss?):$/.test(target.protocol) || target.origin === previewOrigin) return;
    found.add(siteUrl && sameSite(address, siteUrl) ? "site_link" : "external_request");
  }
  const missing = (address: string) => { if (URL.parse(address)?.origin === previewOrigin) found.add("local_request_missing"); };
  return {
    /** 換下一個任務，重新計算。 */
    reset(url: string | undefined): void { found.clear(); siteUrl = url; },
    /** 離開預覽的請求；不論成功、失敗或被擋下都算。 */
    outside,
    watch(context: BrowserContext): void {
      context.on("request", (r) => { if (FUNCTIONAL.has(r.resourceType())) outside(r.url()); });
      context.on("response", (r) => { if (r.status() >= 400 && FUNCTIONAL.has(r.request().resourceType())) missing(r.url()); });
      // 網頁自己取消的請求不算失敗。
      context.on("requestfailed", (r) => { if (FUNCTIONAL.has(r.resourceType()) && !r.failure()?.errorText.includes("ERR_ABORTED")) missing(r.url()); });
      // 預覽只提供檔案，所以連回自己的 WebSocket 一定不通。
      const sockets = (page: Page) => page.on("websocket", (socket) => { outside(socket.url()); missing(socket.url().replace(/^ws/, "http")); });
      context.pages().forEach(sockets);
      context.on("page", sockets);
    },
    list: (): EncounteredLimit[] => ORDER.filter((x) => found.has(x)),
  };
}
