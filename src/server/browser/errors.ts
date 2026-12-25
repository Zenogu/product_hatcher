/** 名稱沿用契約的原因碼與動作錯誤碼；url_not_allowed 是呼叫端傳入不可開啟的網址。 */
export type BrowserErrorCode = "browser_crashed" | "browser_tool_failed" | "interrupted" | "url_not_allowed";

const MESSAGES: Record<BrowserErrorCode, string> = {
  browser_crashed: "測試瀏覽器意外關閉。",
  browser_tool_failed: "測試瀏覽器操作失敗。",
  interrupted: "已取消。",
  url_not_allowed: "不能開啟這個網址。",
};

/** 某一步超過時限；放在 BrowserError 的 cause，讓呼叫端不必比對文字。 */
export class StepTimeout extends Error {}

/** message 是固定文案；原始錯誤可能含網址或頁面內容，只放在 cause，不可直接顯示或送給模型。 */
export class BrowserError extends Error {
  readonly code: BrowserErrorCode;
  constructor(code: BrowserErrorCode, cause?: unknown) {
    super(MESSAGES[code], { cause });
    this.name = "BrowserError";
    this.code = code;
  }
}
