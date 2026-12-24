/** 契約時間是 UTC，畫面換成這台電腦的時區。 */
const TIME = new Intl.DateTimeFormat("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const formatTime = (utc: string) => TIME.format(new Date(utc));

/** 契約的長度上限以字元計算，表情符號等算一個字。 */
export const textLength = (text: string) => [...text].length;
export function textError(text: string, max: number, empty: string): string | null {
  if (!text.trim()) return empty;
  const length = textLength(text.trim());
  return length > max ? `最多 ${max.toLocaleString("en-US")} 字，目前 ${length.toLocaleString("en-US")} 字。` : null;
}
