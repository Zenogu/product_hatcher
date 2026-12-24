// 組成離線 HTML 與 ZIP（ADR-0004）。資料、樣式與程式都內嵌；圖片用相對路徑。
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

export type Bundle = { script: string; style: string };
export const readBundle = async (dir: URL): Promise<Bundle> => {
  const [script, style] = await Promise.all(["report.js", "report.css"].map((file) => readFile(new URL(file, dir), "utf8")));
  return { script: script!, style: style! };
};

/** json 就是 run.json 的內容；把 < 換成 \u003c 後，解析結果相同，但不可能結束 script 或變成 HTML。 */
export function reportHtml(json: string, bundle: Bundle): string {
  const script = bundle.script.replace(/<(?=\/script|script|!--)/gi, "\\x3c"), style = bundle.style.replace(/<(?=\/style)/gi, "\\3c ");
  const csp = `default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width"><title>測試報告（AI 模擬）</title><style>${style}</style></head>
<body><div id="report"></div><noscript>請用 Chrome 或 Edge 開啟這份報告，並允許執行 JavaScript。</noscript><script type="application/json" id="report-data">${json.replaceAll("<", "\\u003c")}</script><script>${script}</script></body></html>
`;
}

/** 回傳依序的片段。PNG 已壓縮過，直接放入，不再複製一份到記憶體。 */
export function zip(files: Iterable<[name: string, data: Uint8Array]>, modified: Date): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  const archive = new Zip((error, chunk) => { if (error) throw error; chunks.push(chunk); });
  for (const [name, data] of files) {
    const entry = name.endsWith(".png") ? new ZipPassThrough(name) : new ZipDeflate(name);
    entry.mtime = modified;
    archive.add(entry);
    entry.push(data, true);
  }
  archive.end();
  return chunks;
}
