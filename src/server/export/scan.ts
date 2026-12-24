// 匯出前的機密掃描（ADR-0004）：本機保存的金鑰、帳號與密碼，以及這台電腦的路徑。訊息只寫位置，不寫找到的內容。
import { readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { MASK } from "../secrets/redact.ts";

export type Problem = { path: string; message: string };
type Redact = (text: string) => string;

const PLACES: Record<string, string> = { run: "測試設定", attempts: "任務結果", actions: "操作紀錄", evidence: "畫面紀錄", analysis: "問題分析", chart: "圖表統計", resources: "圖片清單" };

// 契約固定的字（例如 user_stopped）不是機密。程式產生的代號、雜湊、時間可能碰巧含有短帳號，只有整個值等於機密才算。
const SCHEMAS = new URL("../../../contracts/schemas/", import.meta.url);
const vocabulary = new Set<string>();
function collect(schema: unknown): void {
  if (!schema || typeof schema !== "object") return;
  for (const [key, value] of Object.entries(schema)) {
    if (key === "const" && typeof value === "string") vocabulary.add(value);
    else if (key === "enum" && Array.isArray(value)) for (const word of value) { if (typeof word === "string") vocabulary.add(word); }
    else collect(value);
  }
}
for (const file of readdirSync(SCHEMAS)) if (file.endsWith(".json")) collect(JSON.parse(readFileSync(new URL(file, SCHEMAS), "utf8")));
const GENERATED = /(Ids?|[sS]ha256|At|Ref|Version|^sameActionKey|^resourcePath|^path)$/;

/** 原文與網址解碼後的樣子；解不開就只看原文。 */
function forms(text: string): string[] {
  if (!text.includes("%")) return [text];
  const decoded = text.replace(/(?:%[0-9a-f]{2})+/gi, (part) => { try { return decodeURIComponent(part); } catch { return part; } });
  return [text, decoded];
}

const slashes = (text: string) => text.replace(/[\\/]+/g, "/").toLowerCase();
const PROGRAM = fileURLToPath(new URL("../../../", import.meta.url));
/** 這台電腦的資料夾、任何 Windows 使用者資料夾，以及 file: 網址。一般網站提到的其他路徑（例如 C:\Program Files）不算。 */
export function localPathFinder(folders: string[]): (text: string) => boolean {
  const own = [homedir(), tmpdir(), PROGRAM, ...folders].map((f) => slashes(f).replace(/\/$/, "")).filter((f) => f.length > 3);
  return (text) => forms(text).some((form) => {
    const plain = slashes(form);
    return own.some((folder) => plain.includes(folder)) || /(?<![a-z0-9])(?:[a-z]:\/users\/[^/\s]|file:\/[a-z]:)/.test(plain);
  });
}

/** 檢查每一個文字欄位；同一欄位可能同時有兩種問題。 */
export function scan(data: object, redact: Redact, hasLocalPath: (text: string) => boolean): Problem[] {
  const problems: Problem[] = [];
  const visit = (value: unknown, path: string, key: string): void => {
    if (typeof value === "string") {
      const place = `${PLACES[path.split("/")[1]!] ?? "報告資料"}（${path}）`, generated = GENERATED.test(key);
      const secret = !vocabulary.has(value) && forms(value).some((form) => { const masked = redact(form); return masked !== form && (!generated || masked === MASK); });
      if (secret) problems.push({ path, message: `${place}含有金鑰、測試帳號或密碼，所以沒有匯出。` });
      if (hasLocalPath(value)) problems.push({ path, message: `${place}含有這台電腦的檔案路徑，所以沒有匯出。` });
    } else if (Array.isArray(value)) value.forEach((item, i) => { visit(item, `${path}/${i}`, key); });
    else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) visit(item, `${path}/${name}`, name);
  };
  visit(data, "", "");
  return problems;
}
