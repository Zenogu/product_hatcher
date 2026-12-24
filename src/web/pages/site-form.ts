import { textError } from "../format.ts";

export const SUMMARY_MAX = 4000, NAME_MAX = 60;

/** 把使用者輸入的網址整理成契約接受的寫法（中文網域與路徑會轉成標準編碼）；不合格回 null。 */
export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  // 主機前不可有帳號密碼；與契約 httpUrl 的規則相同。
  if (!/^https?:\/\/[^@/?#\s]+([/?#]\S*)?$/i.test(text) || !URL.canParse(text)) return null;
  return new URL(text).href;
}
export const urlError = (input: string) => (normalizeUrl(input) ? null : "網址要以 http:// 或 https:// 開頭，且不能包含帳號密碼。");
export const summaryError = (input: string) => textError(input, SUMMARY_MAX, "請寫幾句簡介。");
