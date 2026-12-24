// 解析 HTML、CSS、JavaScript：語法錯誤、本地引用、頁面之間的關係，以及是否為第一版支援的靜態網頁。
import { parse as parseJs } from "acorn";
import { defaultTreeAdapter as tree, parse as parseHtml, type DefaultTreeAdapterTypes as T } from "parse5";
import postcss from "postcss";
import type { StaticSource } from "../../shared/generated/change.schema.d.ts";

export type Texts = ReadonlyMap<string, string>;
export const isEditable = (path: string): boolean => /\.(html?|css|js|mjs)$/.test(path);
export const isHtml = (path: string): boolean => /\.html?$/.test(path);

/** 不是 UTF-8 就回 null：寫回時無法保證其他內容一字不差，所以不交給模型，也不修改。 */
export function decodeText(data: Uint8Array): string | null {
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data); } catch { return null; }
}

// ---- 網址路徑 → 檔案 ----
export function decodePath(pathname: string): string | null {
  try { return decodeURIComponent(pathname.replace(/^\//, "")); } catch { return null; }
}
/** 找檔案的順序與 derive.ts 的 previewPage 相同，預覽開到的才會是檢查過的那一頁。 */
export function findFile(files: ReadonlySet<string>, pathname: string): string | null {
  const path = decodePath(pathname);
  return path === null ? null : [path, `${path}index.html`, `${path}/index.html`, `${path}.html`].find((x) => files.has(x)) ?? null;
}

// ---- HTML ----
type Html = { errors: number; refs: string[]; links: string[]; base: string | null; styles: string[]; scripts: { text: string; module: boolean }[]; body: T.Element | null; scriptFiles: string[] };
const attribute = (node: T.Element, name: string) => node.attrs.find((a) => a.name === name)?.value;
const textOf = (node: T.Element) => node.childNodes.map((x) => (tree.isTextNode(x) ? x.value : "")).join("");
const ELEMENT_REFS: Record<string, string[]> = {
  link: ["href"], script: ["src"], img: ["src"], source: ["src"], iframe: ["src"], video: ["src", "poster"], audio: ["src"], track: ["src"], embed: ["src"], object: ["data"], input: ["src"], a: ["href"], area: ["href"], form: ["action"],
};

export function readHtml(text: string): Html {
  const html: Html = { errors: 0, refs: [], links: [], base: null, styles: [], scripts: [], body: null, scriptFiles: [] };
  const queue: T.ParentNode[] = [parseHtml(text, { onParseError: () => { html.errors++; } })];
  for (let node = queue.pop(); node; node = queue.pop()) {
    // 不用遞迴，避免很深的頁面讓程式中斷；倒著放入才會依文件順序處理。
    for (const child of node.childNodes.toReversed()) if ("childNodes" in child) queue.push(child);
    if ("content" in node) queue.push(node.content);
    if (!tree.isElementNode(node)) continue;
    const { tagName } = node;
    if (tagName === "body") html.body ??= node;
    if (tagName === "base") html.base ??= attribute(node, "href") ?? null;
    for (const name of ELEMENT_REFS[tagName] ?? []) {
      const value = attribute(node, name);
      if (value) html.refs.push(value);
      if (value && ["a", "area", "form"].includes(tagName)) html.links.push(value);
    }
    if (tagName === "img" || tagName === "source") for (const part of (attribute(node, "srcset") ?? "").split(/,\s+/)) { const url = part.trim().split(/\s+/)[0]; if (url) html.refs.push(url); }
    const style = attribute(node, "style");
    if (style) html.styles.push(`x{${style}}`);
    if (tagName === "style") html.styles.push(textOf(node));
    if (tagName !== "script") continue;
    const src = attribute(node, "src"), type = (attribute(node, "type") ?? "").trim().toLowerCase();
    if (src) html.scriptFiles.push(src);
    else if (type === "module" || type === "" || /^(text|application)\/(x-)?(java|ecma)script$/.test(type)) html.scripts.push({ text: textOf(node), module: type === "module" });
  }
  return html;
}

// ---- 語法 ----
const parses = (work: () => unknown) => { try { work(); return true; } catch { return false; } };
const jsParses = (text: string, sourceType: "script" | "module") => parses(() => parseJs(text, { ecmaVersion: "latest", sourceType, allowHashBang: true }));
const cssErrors = (text: string) => (parses(() => postcss.parse(text)) ? 0 : 1);

export function syntaxErrors(path: string, text: string): number {
  if (path.endsWith(".css")) return cssErrors(text);
  if (path.endsWith(".mjs")) return jsParses(text, "module") ? 0 : 1;
  if (path.endsWith(".js")) return jsParses(text, "script") || jsParses(text, "module") ? 0 : 1; // 只看檔案無法知道會用哪一種方式載入
  const html = readHtml(text);
  return html.errors + html.styles.reduce((sum, css) => sum + cssErrors(css), 0) + html.scripts.filter((s) => !jsParses(s.text, s.module ? "module" : "script")).length;
}

// ---- 引用 ----
const cssRefs = (text: string): string[] => [...text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)|@import\s+(?:"([^"]+)"|'([^']+)')/gi)].map((m) => m.slice(1).find(Boolean) ?? "").filter(Boolean);
const jsRefs = (text: string): string[] =>
  [...text.matchAll(/\b(?:import|export)\b(?:[^"'();]{0,2000}?\bfrom)?\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']/g)].map((m) => m[1] ?? m[2]!).filter((ref) => /^\.{0,2}\//.test(ref));

const LOCAL = "http://preview.invalid";
const pageUrl = (path: string) => `${LOCAL}/${path.split("/").map(encodeURIComponent).join("/")}`;
/** 相對於頁面解析；外部網址、錨點、data: 等回 null。 */
function localPathname(ref: string, base: string): string | null {
  const url = ref.trim().startsWith("#") ? null : URL.parse(ref.trim(), base);
  return url?.origin === LOCAL ? url.pathname : null;
}
/** 引用的位址；imported 表示會被這個檔案載入執行或套用（樣式與程式）。 */
function references(path: string, text: string): { pathname: string; imported: boolean }[] {
  const own = pageUrl(path), out: { pathname: string; imported: boolean }[] = [];
  const add = (refs: string[], base: string, imported: boolean) => { for (const ref of refs) { const pathname = localPathname(ref, base); if (pathname !== null) out.push({ pathname, imported }); } };
  if (path.endsWith(".css")) add(cssRefs(text), own, true);
  else if (!isHtml(path)) add(jsRefs(text), own, true);
  else {
    const html = readHtml(text), base = (html.base && URL.parse(html.base, own)?.href) || own;
    add(html.refs, base, true);
    for (const css of html.styles) add(cssRefs(css), base, true);
    for (const script of html.scripts) add(jsRefs(script.text), base, true);
    const links = new Set(html.links.map((ref) => localPathname(ref, base)));
    return out.map((x) => (links.has(x.pathname) ? { ...x, imported: false } : x));
  }
  return out;
}

/** 找不到檔案的本地引用。 */
export function missingReferences(texts: Texts, files: ReadonlySet<string>): Set<string> {
  const missing = new Set<string>();
  for (const [path, text] of texts) for (const { pathname } of references(path, text)) if (!findFile(files, pathname)) missing.add(`${path} → ${decodePath(pathname) ?? pathname}`);
  return missing;
}

/** 每個 HTML 直接或間接載入的樣式與程式，含頁面自己。 */
export function pageAssets(texts: Texts, files: ReadonlySet<string>): Map<string, Set<string>> {
  const loads = new Map([...texts].map(([path, text]) => [path, references(path, text).flatMap(({ pathname, imported }) => {
    const file = imported ? findFile(files, pathname) : null;
    return file && !isHtml(file) && texts.has(file) ? [file] : [];
  })]));
  return new Map([...texts.keys()].filter(isHtml).map((page) => {
    const seen = new Set([page]);
    for (const path of seen) for (const next of loads.get(path) ?? []) seen.add(next); // Set 走訪時會包含剛加入的項目
    return [page, seen];
  }));
}

/** 頁面上可以點的完整網址。 */
export const absoluteLinks = (text: string): string[] => readHtml(text).links.filter((x) => /^(https?:)?\/\//i.test(x.trim())).flatMap((x) => URL.parse(x.trim(), LOCAL)?.href ?? []);

// ---- 是否支援 ----
export const isFrameworkSource = (path: string): boolean => /\.(jsx|tsx|vue|svelte)$/i.test(path);

/** 頁面只有空的容器，內容全靠打包後的程式產生。手寫的程式不算。 */
export function isBundledOutput(entryHtml: string, texts: Texts, files: ReadonlySet<string>): boolean {
  const html = readHtml(texts.get(entryHtml) ?? "");
  if (!html.body || !html.scriptFiles.length) return false;
  const stack: T.ChildNode[] = [...html.body.childNodes];
  let containers = 0;
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (tree.isTextNode(node) && node.value.trim()) return false;
    if (!tree.isElementNode(node) || ["script", "noscript", "style", "link", "template"].includes(node.tagName)) continue;
    if (!["div", "main", "section"].includes(node.tagName)) return false;
    containers++;
    stack.push(...node.childNodes);
  }
  const base = (html.base && URL.parse(html.base, pageUrl(entryHtml))?.href) || pageUrl(entryHtml);
  return containers > 0 && html.scriptFiles.some((src) => {
    const pathname = localPathname(src, base), file = pathname && findFile(files, pathname), text = file ? texts.get(file) : undefined;
    if (!pathname) return false;
    return /(^|[/.-])(bundle|chunk|vendor|runtime)([.-]|$)|[.-][A-Za-z0-9_-]{8,}\.m?js$/.test(pathname) || (text !== undefined && text.length > 2000 && text.length / text.split("\n").length > 500);
  });
}

export type EntryChoice = { entryHtml: string } | { candidates: string[] } | null;
/** 只有一個首頁檔名，或只有一個 HTML 時直接採用；不然列出候選，由使用者選。 */
export function chooseEntry(paths: readonly string[]): EntryChoice {
  const pages = paths.filter(isHtml), homes = pages.filter((p) => /(^|\/)index\.html?$/i.test(p)), candidates = homes.length ? homes : pages;
  return !candidates.length ? null : candidates.length === 1 ? { entryHtml: candidates[0]! } : { candidates: candidates.toSorted((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1)).slice(0, 50) };
}
export type SupportReason = StaticSource["support"]["reasons"][number];
