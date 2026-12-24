// 修改功能唯一使用瀏覽器的地方，以及預覽的固定連接埠（ADR-0004）。
import type { PageComparison } from "../../shared/generated/change.schema.d.ts";

export type CaptureFailure = Extract<PageComparison["before"], { status: "failed" }>["reason"];
/** 頁面打不開、逾時、離開預覽或瀏覽器錯誤。 */
export class PreviewPageError extends Error {
  readonly reason: CaptureFailure;
  constructor(reason: CaptureFailure, options?: ErrorOptions) { super(reason, options); this.name = "PreviewPageError"; this.reason = reason; }
}
export type PreviewRequest = {
  url: string;
  /** Playwright 的 resourceType()，例如 document、fetch、image。 */
  resourceType: string;
  /** failed：連不上或回應 4xx、5xx；blocked：被瀏覽器函式擋下。 */
  outcome: "ok" | "failed" | "blocked";
};
export type PreviewPage = {
  /** 主文件最多能往下捲多少 px。 */
  maxScrollY: number;
  /** 捲到指定位置，等畫面穩定後拍下視窗；1280×800 的 PNG。 */
  screenshot(scrollY: number): Promise<Buffer>;
  /** 到目前為止，頁面沒有捕捉的錯誤訊息。 */
  errors(): readonly string[];
  /** 到目前為止，頁面送出的請求，含被擋下的。 */
  requests(): readonly PreviewRequest[];
  close(): Promise<void>;
};
/**
 * 用全新的工作階段開啟一頁並等到穩定。實作必須做到（static-change.md「怎麼拍才公平」、ADR-0002、ADR-0004）：
 * 1280×800、比例 1、關閉動畫、停用 service worker、不登入、不點擊、不輸入；
 * 主文件只能停在 url 的來源，離開就丟出 left_preview；
 * 對其他網站只允許 GET、HEAD，其餘擋下；4310 與另一個預覽埠一律擋下。
 */
export type OpenPreviewPage = (url: string, options: { signal: AbortSignal }) => Promise<PreviewPage>;

// 待接線：src/server/browser/index.ts 有對應的匯出後，改成
//   export { openPreviewPage } from "../browser/index.ts";
// 在那之前 createRevision 會直接失敗（internal_error），不送出模型請求，也不假裝拍過截圖。
export const openPreviewPage = null as OpenPreviewPage | null;

/** 契約固定的位址；測試改用臨時埠。 */
export const previewPorts = { before: 4311, after: 4312 };
