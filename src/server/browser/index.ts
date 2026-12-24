// 瀏覽器工作階段、觀察、動作與證據。其他模組只能從這裡匯入；T11 只能新增匯出，不可改既有簽名。
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { createSession, type OpenResult, type SessionOptions } from "./session.ts";

export { BrowserError, type BrowserErrorCode } from "./errors.ts";
export type { AccessResult, AccessStatus } from "./access.ts";
export { createSession, type BrowserSession, type Observed, type OpenResult, type SessionOptions } from "./session.ts";

export { planAction, type ToolCall } from "./actions.ts";
export { createTaskBrowser, type ActionResult, type Recorder, type Started, type TaskBrowser, type TaskBrowserOptions, type TaskScope, type TaskSession, type WaitResult } from "./task.ts";
export type { EncounteredLimit } from "./limits.ts";
export { storageRecorder } from "./recorder.ts";
export { openPreviewPage, PreviewPageError, type CaptureFailure, type PreviewPage, type PreviewRequest } from "./preview.ts";

/** 只檢查 Playwright 的 Chromium 是否已下載，不啟動瀏覽器。 */
export const isBrowserReady = (): boolean => existsSync(chromium.executablePath());

/**
 * 用全新的瀏覽器開啟網址、觀察一次、然後關閉。
 * 網站打不開、要登入等都是正常結果，寫在 access；瀏覽器當掉、取消或網址不允許才丟 BrowserError。
 * 網頁一開啟就跳出的對話框會自動按「取消」，否則無法截圖。
 */
export async function openAndObserve(url: string, options: Omit<SessionOptions, "dialogs"> = {}): Promise<OpenResult> {
  const session = await createSession({ ...options, dialogs: "dismiss" });
  try { return await session.open(url); } finally { await session.close(); }
}
