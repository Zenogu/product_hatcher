// 合併各層 iframe 的收集結果，轉成 ModelObservation 的內容。
import type { Frame, Page } from "playwright";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import { collect, type FrameMask, type RawElement, type RawPage } from "./collect.ts";

export const VIEWPORT: ModelObservation["viewport"] = { width: 1280, height: 800, deviceScaleFactor: 1 };
const MAX = { elements: 300, label: 500, value: 2000, options: 200, text: 20_000 };

type Content = Pick<ModelObservation, "scroll" | "canScroll" | "elements" | "visibleText" | "visibleTextTruncated">;
export type Snapshot = {
  content: Content;
  /** 內容相同時 key 相同；只在執行器內部比較。 */
  key: string;
  loaded: boolean;
  frameUrls: string[];
  newPassword: boolean;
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

type Part = { elements: RawElement[]; text: string[]; frameUrls: string[]; loaded: boolean };

/** iframe 的內容連不上或正在換頁時，Playwright 可能一直等；超過時間就略過它，不拖垮整個觀察。 */
const CHILD_TIMEOUT = 2_000;
async function optional<T>(work: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), CHILD_TIMEOUT); });
  try { return await Promise.race([work.catch(() => null), late]); } finally { clearTimeout(timer); }
}

async function visit(frame: Frame, at: Placement, mask: FrameMask | null): Promise<Part & Pick<RawPage, "scroll" | "canScroll">> {
  // 沒有網址或停在瀏覽器錯誤頁的 iframe 沒有網頁內容可讀。
  const children = frame.childFrames().filter((c) => c.url() && !c.url().startsWith("chrome-error:"));
  const handles = await Promise.all(children.map((c) => optional(c.frameElement())));
  const raw = await frame.evaluate(collect, { mask, frames: handles });
  void Promise.all(handles.map((h) => h?.dispose())).catch(() => {});
  const out = { elements: [] as RawElement[], text: [] as string[], frameUrls: [] as string[], loaded: raw.loaded, scroll: raw.scroll, canScroll: raw.canScroll };
  for (const item of raw.items) {
    if (item.kind === "text") out.text.push(item.text);
    else if (item.kind === "element") out.elements.push({ ...item.element, box: place(item.element.box, at) });
    else {
      const child = children[item.frame]!, box = place({ ...item.at, width: item.at.scaleX, height: item.at.scaleY }, at);
      out.frameUrls.push(child.url());
      const part = await optional(visit(child, { x: box.x, y: box.y, scaleX: box.width, scaleY: box.height }, item.mask));
      if (!part) { out.loaded = false; continue; }
      out.elements.push(...part.elements);
      out.text.push(...part.text);
      out.frameUrls.push(...part.frameUrls);
      out.loaded &&= part.loaded;
    }
  }
  return out;
}

export async function snapshot(page: Page): Promise<Snapshot> {
  const main = await visit(page.mainFrame(), { x: 0, y: 0, scaleX: 1, scaleY: 1 }, null);
  const content = toContent(main);
  return { content, key: JSON.stringify([page.url(), content]), loaded: main.loaded, frameUrls: main.frameUrls, newPassword: main.elements.some((e) => e.newPassword) };
}
