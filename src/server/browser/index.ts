// 瀏覽器工作階段、觀察、動作與證據。openAndObserve() 等介面由 T07 加入。
import { existsSync } from "node:fs";
import { chromium } from "playwright";

/** 只檢查 Playwright 的 Chromium 是否已下載，不啟動瀏覽器。 */
export const isBrowserReady = (): boolean => existsSync(chromium.executablePath());
