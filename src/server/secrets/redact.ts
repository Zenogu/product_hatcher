// 把已知的機密從文字中遮掉。用於保存或送出來自受測網頁的文字之前。
export const MASK = "[已遮蔽]";

/** 1～2 個字的值不遮蔽：會把一般文字遮得無法閱讀，而且本來就不構成機密。 */
export function createRedactor(values: string[]): (text: string) => string {
  const forms = values.filter((v) => v.length >= 3).flatMap((v) => {
    const encoded = v.isWellFormed() ? encodeURIComponent(v) : v;
    return [v, encoded, encoded.replaceAll("%20", "+"), JSON.stringify(v).slice(1, -1)];
  });
  const sorted = [...new Set(forms)].sort((a, b) => b.length - a.length); // 長的先遮，避免只遮到一部分
  return (text) => sorted.reduce((out, form) => out.replaceAll(form, MASK), text).replace(/sk-ant-[A-Za-z0-9_-]+/g, MASK);
}
