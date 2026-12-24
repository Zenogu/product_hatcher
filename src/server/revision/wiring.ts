// 修改功能唯一使用瀏覽器的地方，以及預覽的固定連接埠（ADR-0004）。
import type { PreviewPage } from "../browser/index.ts";

export { openPreviewPage, PreviewPageError, type CaptureFailure, type PreviewPage, type PreviewRequest } from "../browser/index.ts";
/** 用全新的工作階段開啟一頁並等到穩定；失敗時丟出 PreviewPageError。 */
export type OpenPreviewPage = (url: string, options: { signal: AbortSignal }) => Promise<PreviewPage>;

/** 契約固定的位址；測試改用臨時埠。 */
export const previewPorts = { before: 4311, after: 4312 };
