// 合併各層 iframe 的收集結果，轉成 ModelObservation 的內容。
import type { Frame, Page } from "playwright";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import { collect, type FrameMask, type RawElement, type RawItem, type RawMeta, type RawPage } from "./collect.ts";

export const VIEWPORT: ModelObservation["viewport"] = { width: 1280, height: 800, deviceScaleFactor: 1 };
/** 與 secrets/redact.ts 的標記相同（單元測試比對）。 */
export const MASK = "[已遮蔽]";
const MAX = { elements: 300, label: 500, value: 2000, options: 200, text: 20_000 };

type Content = Pick<ModelObservation, "scroll" | "canScroll" | "elements" | "visibleText" | "visibleTextTruncated">;
export type Box = RawElement["box"];
export type Redact = (text: string) => string;
/** 觀察到的元素在網頁中的位置，順序與 content.elements 相同；只供執行器使用。 */
export type Located = { frame: Frame; prefix: string; at: string; place: Placement; region: RawMeta["region"]; canChoose: boolean };
export type Snapshot = {
  content: Content;
  /** 內容相同時 key 相同；只在執行器內部比較。 */
  key: string;
  loaded: boolean;
  frameUrls: string[];
  newPassword: boolean;
  url: string;
  title: string;
  /** 開啟中的彈窗、選單，由下到上。 */
  layers: string[];
  located: Located[];
  /** 畫面拆成一塊一塊：位置 → 內容。用來判斷進展，以及找出自己會變的區塊。 */
  regions: Map<string, string>;
  /** 截圖中必須遮蔽的範圍：密碼欄與已知機密。 */
  masks: Box[];
};
export type View = {
  redact?: Redact;
  /** 剛被點開的下拉選單（prefix + at）；選項此時才提供。 */
  opened?: string | null;
};

export type Placement = { x: number; y: number; scaleX: number; scaleY: number };
export const place = (box: RawElement["box"], at: Placement): RawElement["box"] =>
  ({ x: at.x + box.x * at.scaleX, y: at.y + box.y * at.scaleY, width: box.width * at.scaleX, height: box.height * at.scaleY });

const round = (n: number) => Math.round(n * 100) / 100;
/** 截短時不切斷表情符號等成對字元。 */
export const cut = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, max).replace(/[\uD800-\uDBFF]$/, ""));

export function toContent(raw: { scroll: Content["scroll"]; canScroll: Content["canScroll"]; elements: RawElement[]; text: string[] }): Content {
  const text = raw.text.join("\n").split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
  return {
    scroll: raw.scroll, canScroll: raw.canScroll,
    elements: raw.elements.slice(0, MAX.elements).map((e, i) => ({
      elementId: `e${i + 1}`, role: e.role, visibleLabel: e.label === null ? null : cut(e.label, MAX.label),
      box: { x: round(e.box.x), y: round(e.box.y), width: round(e.box.width), height: round(e.box.height) },
      enabled: e.enabled, states: e.states, value: e.role === "password" || e.value === null ? null : cut(e.value, MAX.value),
      options: e.options && e.options.slice(0, MAX.options).map((o) => cut(o, MAX.label)),
    })),
    visibleText: cut(text, MAX.text), visibleTextTruncated: text.length > MAX.text,
  };
}

type Part = { elements: RawElement[]; located: (Located & RawMeta)[]; text: string[]; layers: string[]; regions: Map<string, string>; masks: Box[]; frameUrls: string[]; loaded: boolean };

/** iframe 的內容連不上或正在換頁時，Playwright 可能一直等；超過時間就略過它，不拖垮整個觀察。 */
const CHILD_TIMEOUT = 2_000;
/** 有網頁內容的 iframe 與它的元素；沒有網址或停在瀏覽器錯誤頁的不算。編號（prefix）由此決定。 */
export async function childFrames(frame: Frame) {
  const children = frame.childFrames().filter((c) => c.url() && !c.url().startsWith("chrome-error:"));
  return { children, handles: await Promise.all(children.map((c) => optional(c.frameElement()))) };
}
async function optional<T>(work: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CHILD_TIMEOUT); });
  try { return await Promise.race([work.catch(() => null), late]); } finally { clearTimeout(timer); }
}

type TextItem = Extract<RawItem, { kind: "text" }>;
/** 組合一段文字並遮蔽機密；只露出一部分的機密整段換掉。回傳需要在截圖上遮住的片段。 */
export function readText(pieces: TextItem["pieces"], redact: Redact): { text: string; hidden: TextItem["pieces"]; blocks: Map<string, string> } {
  const hidden = new Set<TextItem["pieces"][number]>(), blocks = new Map<string, string>(), groups = new Map<string, TextItem["pieces"]>();
  const parts = pieces.map((p) => {
    const text = redact(p.text), secret = text !== p.text || (p.raw !== null && redact(p.raw) !== p.raw);
    if (secret) hidden.add(p);
    groups.set(p.at, [...groups.get(p.at) ?? [], p]);
    return p.lead + (secret && text === p.text ? MASK : text);
  });
  // 機密被拆成好幾段（例如中間換了樣式）時，每一段單獨看都不像機密，要合起來看。
  for (const group of groups.values()) {
    const whole = group.map((p) => p.text).join("");
    if (!group.some((p) => hidden.has(p)) && redact(whole) !== whole) for (const p of group) { hidden.add(p); parts[pieces.indexOf(p)] = p.lead + MASK; }
  }
  pieces.forEach((p, i) => blocks.set(p.at, (blocks.get(p.at) ?? "") + parts[i]!));
  return { text: redact(parts.join("")), hidden: [...hidden], blocks };
}
function redactElement(e: RawElement, meta: RawMeta, redact: Redact): RawElement {
  const label = e.label === null ? null : redact(e.label), partly = meta.rawLabel !== null && redact(meta.rawLabel) !== meta.rawLabel;
  return { ...e, label: partly && label === e.label ? MASK : label, value: e.value === null ? null : redact(e.value), options: e.options && e.options.map(redact) };
}

async function visit(frame: Frame, at: Placement, mask: FrameMask | null, view: View = {}, prefix = ""): Promise<Part & Pick<RawPage, "scroll" | "canScroll" | "title">> {
  const redact = view.redact ?? ((text: string) => text);
  const { children, handles } = await childFrames(frame);
  const raw = await frame.evaluate(collect, { mask, frames: handles });
  void Promise.all(handles.map((h) => h?.dispose())).catch(() => {});
  const out: Awaited<ReturnType<typeof visit>> = { elements: [], located: [], text: [], layers: raw.layers.map(redact), regions: new Map(), masks: [], frameUrls: [], loaded: raw.loaded, scroll: raw.scroll, canScroll: raw.canScroll, title: redact(raw.title) };
  for (const s of raw.scrollers) out.regions.set(`s:${prefix}${s.at}`, `${s.x},${s.y}`);
  if (prefix && (raw.scroll.x || raw.scroll.y)) out.regions.set(`s:${prefix}`, `${raw.scroll.x},${raw.scroll.y}`);
  for (const item of raw.items) {
    if (item.kind === "text") {
      const { text, hidden, blocks } = readText(item.pieces, redact);
      out.text.push(text);
      for (const [block, content] of blocks) out.regions.set(`t:${prefix}${block}`, (out.regions.get(`t:${prefix}${block}`) ?? "") + content);
      for (const p of hidden) if (p.box) out.masks.push(place(p.box, at));
    } else if (item.kind === "element") {
      const box = place(item.element.box, at), { meta } = item, e = { ...redactElement(item.element, meta, redact), box };
      if (e.role === "password" || e.value !== item.element.value) out.masks.push(box);
      if (view.opened === prefix + meta.at && meta.choices) { e.options = meta.choices.map(redact); e.states = [...e.states, "expanded"]; out.layers.push("下拉選單"); }
      out.elements.push(e);
      out.located.push({ ...meta, frame, prefix, place: at, canChoose: e.options !== null });
      // 焦點不算進展；密碼只看字數有沒有變。
      out.regions.set(`e:${prefix}${meta.at}`, JSON.stringify([e.role, e.label, [box.x, box.y, box.width, box.height].map(Math.round), e.enabled, e.states.filter((x) => x !== "focused"), e.value, meta.filled, e.options]));
    } else {
      const child = children[item.frame]!, box = place({ ...item.at, width: item.at.scaleX, height: item.at.scaleY }, at);
      out.frameUrls.push(child.url());
      const part = await optional(visit(child, { x: box.x, y: box.y, scaleX: box.width, scaleY: box.height }, item.mask, view, `${prefix}${item.frame}>`));
      if (!part) { out.loaded = false; continue; }
      out.elements.push(...part.elements);
      out.located.push(...part.located);
      out.text.push(...part.text);
      out.layers.push(...part.layers);
      out.masks.push(...part.masks);
      for (const [key, value] of part.regions) out.regions.set(key, value);
      out.frameUrls.push(...part.frameUrls);
      out.loaded &&= part.loaded;
    }
  }
  return out;
}

export async function snapshot(page: Page, view: View = {}): Promise<Snapshot> {
  const main = await visit(page.mainFrame(), { x: 0, y: 0, scaleX: 1, scaleY: 1 }, null, view);
  const content = toContent(main);
  return { content, key: JSON.stringify([page.url(), content]), loaded: main.loaded, frameUrls: main.frameUrls, newPassword: main.elements.some((e) => e.newPassword), url: page.url(), title: main.title, layers: main.layers, located: main.located, regions: main.regions, masks: main.masks };
}
