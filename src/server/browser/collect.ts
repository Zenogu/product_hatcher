// 在網頁裡執行的收集器。整個 collect() 會被轉成文字送進瀏覽器，所以不能引用函式以外的任何東西。
//
// 判斷「看得見」的方法：在元素或文字的實際位置取樣，用瀏覽器的命中測試找出該點由上到下的所有元素；
// 目標上面只要有不透明的東西就算被蓋住。視窗外、被裁切、縮成 1 px 的內容自然不會被命中。
// 只讀取，不留下任何修改：取樣時暫時加上的樣式在同一段同步程式內移除，畫面與網頁程式都不會察覺。
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";

type ObservedElement = ModelObservation["elements"][number];
export type RawElement = Omit<ObservedElement, "elementId" | "visibleLabel"> & { label: string | null; newPassword: boolean };
/** iframe 內每一格（cell px）在外層是否看得見；bits 依列排序，"1" 為看得見。 */
export type FrameMask = { cell: number; columns: number; bits: string };
type Box = ObservedElement["box"];
/** 一段看得見的文字。at 是所在區塊的位置；raw 只在畫面上的字和原文不同（被裁切、轉大寫）時提供，用來核對機密。 */
export type RawPiece = { at: string; lead: string; text: string; raw: string | null; box: Box | null };
/** 只供執行器使用，不得交給模型。at 是元素在網頁結構中的位置；filled 是欄位字數；choices 是還沒展開的下拉選項。 */
export type RawMeta = { at: string; region: "navigation" | "main" | "other"; rawLabel: string | null; filled: number; choices: string[] | null };
export type RawItem =
  | { kind: "text"; pieces: RawPiece[] }
  | { kind: "element"; element: RawElement; meta: RawMeta }
  | { kind: "frame"; frame: number; at: { x: number; y: number; scaleX: number; scaleY: number }; mask: FrameMask };
export type RawPage = { items: RawItem[]; loaded: boolean; scroll: ModelObservation["scroll"]; canScroll: ModelObservation["canScroll"]; title: string; layers: string[]; scrollers: { at: string; x: number; y: number }[] };

export function collect({ mask, frames }: { mask: FrameMask | null; frames: (Node | null)[] }): RawPage {
  type Info = { style: CSSStyleDeclaration; opacity: number; block: Element; iconFont: boolean; pointer: boolean; interactive: boolean; passThrough: boolean };
  type Role = ObservedElement["role"];
  type Rgba = [number, number, number, number];
  type Rect = { left: number; top: number; right: number; bottom: number };
  type Piece = { text: string; block: Element | null; node: Node | null; start: number; end: number; raw?: string | null; rect?: DOMRect };

  const width = innerWidth, height = innerHeight, HIDDEN = 0.05, SOLID = 0.95;
  const infos = new Map<Element, Info>(), order: (Element | Text)[] = [], roots: (Document | ShadowRoot)[] = [document];

  // ---- 走訪畫面實際使用的樹：open shadow root 與 slot 都展開 ----
  const flatParent = (n: Node): Element | null => (n as Element).assignedSlot ?? (n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentElement);
  const children = (e: Element): Node[] => {
    if (e.shadowRoot) return [...e.shadowRoot.childNodes];
    if (e instanceof HTMLSlotElement) { const assigned = e.assignedNodes(); if (assigned.length) return assigned; }
    return [...e.childNodes];
  };
  const contains = (outer: Element, inner: Element | null): boolean => { for (let e = inner; e; e = flatParent(e)) if (e === outer) return true; return false; };
  const SKIP = new Set(["HEAD", "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]), OWN_TEXT = new Set(["SELECT", "TEXTAREA", "IFRAME", "OBJECT", "VIDEO", "AUDIO", "CANVAS"]);
  const pending: Node[] = [document.documentElement];
  while (pending.length) {
    const node = pending.pop()!;
    if (node instanceof Text) { if (node.data) order.push(node); continue; }
    if (!(node instanceof Element) || SKIP.has(node.tagName)) continue;
    const style = getComputedStyle(node);
    if (style.display === "none") continue;
    const above = infos.get(flatParent(node)!);
    const inline = style.display === "inline" || style.display === "contents";
    infos.set(node, {
      style, opacity: (above?.opacity ?? 1) * Number(style.opacity), block: inline && above ? above.block : node,
      // 圖示字型的「文字」畫出來是圖，不是使用者讀得到的字。
      iconFont: /icon|symbol|glyph|awesome/i.test(style.fontFamily),
      pointer: style.cursor === "pointer", interactive: false, passThrough: style.pointerEvents === "none",
    });
    order.push(node);
    if (node.shadowRoot) roots.push(node.shadowRoot);
    if (!OWN_TEXT.has(node.tagName)) pending.push(...children(node).reverse());
  }

  // ---- 元素在網頁結構中的位置：同一位置的內容改變，才認得出是同一個區塊（inspect.ts 用相同寫法找回元素） ----
  const paths = new Map<Element, string>([[document.documentElement, ""]]);
  function pathOf(e: Element): string {
    const known = paths.get(e);
    if (known !== undefined) return known;
    const parent = e.parentNode, host = parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
    if (!host) return "?";
    const prefix = pathOf(host) + (parent instanceof ShadowRoot ? "^" : "/");
    [...(parent as Element | ShadowRoot).children].forEach((c, i) => paths.set(c, prefix + i));
    return paths.get(e) ?? "?";
  }
  function regionOf(e: Element): RawMeta["region"] {
    for (let x: Element | null = e; x; x = flatParent(x)) {
      const tag = x.tagName, role = x.getAttribute("role");
      if (tag === "MAIN" || role === "main") return "main";
      if (tag === "NAV" || tag === "HEADER" || role === "navigation" || role === "banner" || role === "menu" || role === "menubar") return "navigation";
    }
    return "other";
  }

  // ---- 顏色 ----
  const pixel = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!, colors = new Map<string, Rgba>();
  function rgba(css: string): Rgba {
    let c = colors.get(css);
    if (!c) {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = "#000";
      pixel.fillStyle = css;
      pixel.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = pixel.getImageData(0, 0, 1, 1).data;
      colors.set(css, c = [r, g, b, a / 255]);
    }
    return c;
  }
  const alike = (a: Rgba, b: Rgba) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= 10;

  const solidity = new Map<Element, boolean>();
  function solid(e: Element): boolean {
    let known = solidity.get(e);
    if (known !== undefined) return known;
    const info = infos.get(e), style = info?.style ?? getComputedStyle(e);
    const image = style.backgroundImage, size = style.backgroundSize;
    known = (info?.opacity ?? 1) >= SOLID && (
      (e instanceof HTMLImageElement && e.naturalWidth > 0) || e instanceof HTMLVideoElement || e instanceof HTMLIFrameElement
      || (e instanceof HTMLCanvasElement && !info?.passThrough)
      || (e instanceof SVGGeometryElement && style.fill !== "none" && !style.fill.startsWith("url") && rgba(style.fill)[3] * Number(style.fillOpacity) >= SOLID)
      || (style.backgroundClip !== "text" && (rgba(style.backgroundColor)[3] >= SOLID
        || (image !== "none" && !/rgba\(|transparent|\/ 0/.test(image) && (size === "cover" || /^100%( 100%)?$/.test(size) || (size === "auto" && style.backgroundRepeat === "repeat"))))));
    solidity.set(e, known);
    return known;
  }

  // ---- 命中測試 ----
  function stackAt(scope: Document | ShadowRoot, x: number, y: number): Element[] {
    return scope.elementsFromPoint(x, y).filter((e) => e.getRootNode() === scope).flatMap((e) => (e.shadowRoot ? [...stackAt(e.shadowRoot, x, y), e] : [e]));
  }
  function stackIfVisible(x: number, y: number, own: (e: Element) => boolean): Element[] | null {
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    if (mask && mask.bits[Math.floor(y / mask.cell) * mask.columns + Math.floor(x / mask.cell)] !== "1") return null;
    const stack = stackAt(document, x, y);
    for (let i = 0; i < stack.length; i++) {
      if (own(stack[i]!)) return stack.slice(i);
      if (solid(stack[i]!)) return null;
    }
    return null;
  }
  /** 目標下方的底色；底下是圖片或半透明時無法確定，回傳 null。 */
  function backdrop(stack: Element[]): Rgba | null {
    for (const e of stack) {
      const { backgroundColor, backgroundImage, backgroundClip } = getComputedStyle(e);
      if (backgroundClip === "text") continue;
      if (backgroundImage !== "none" || /^(IMG|VIDEO|CANVAS|IFRAME)$/.test(e.tagName)) return null;
      const c = rgba(backgroundColor);
      if (c[3] >= SOLID) return c;
      if (c[3] > 0) return null;
    }
    if (mask) return null;
    const page = [document.documentElement, document.body].filter(Boolean).map((e) => getComputedStyle(e));
    if (page.some((s) => s.backgroundImage !== "none")) return null;
    return page.map((s) => rgba(s.backgroundColor)).find((c) => c[3] >= SOLID) ?? [255, 255, 255, 1];
  }

  // ---- 文字：逐行、必要時逐字判斷，只留下真的看得到的部分 ----
  const range = document.createRange();
  function visibleRuns(node: Text, parent: Element): { start: number; end: number }[] {
    const { style, opacity, iconFont } = infos.get(parent)!;
    if (style.visibility !== "visible" || iconFont || opacity <= HIDDEN || parseFloat(style.fontSize) < 3) return [];
    const paint = rgba(style.webkitTextFillColor), clipped = style.backgroundClip === "text" && style.backgroundImage !== "none";
    if (paint[3] * opacity <= HIDDEN && !clipped && style.textShadow === "none") return [];
    const runs: { start: number; end: number }[] = [];
    const add = (start: number, end: number) => { const last = runs.at(-1); if (last?.end === start) last.end = end; else runs.push({ start, end }); };
    const seen = (x: number, y: number) => {
      const stack = stackIfVisible(x, y, (e) => e === parent);
      if (!stack) return false;
      if (clipped || style.textShadow !== "none") return true;
      const behind = backdrop(stack);
      return !behind || !alike(paint, behind);
    };
    (function visit(start: number, end: number) {
      range.setStart(node, start);
      range.setEnd(node, end);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      if (!rects.length) { if (!node.data.slice(start, end).trim() && runs.length) add(start, end); return; }
      if (rects.every((r) => r.bottom <= 0 || r.top >= height || r.right <= 0 || r.left >= width)) return;
      const first = rects[0]!, left = Math.min(...rects.map((r) => r.left)), right = Math.max(...rects.map((r) => r.right));
      if (rects.every((r) => Math.abs(r.top - first.top) < 2)) {
        const y = (first.top + first.bottom) / 2, count = end - start === 1 ? 1 : Math.max(3, Math.ceil((right - left) / 12));
        let hits = 0;
        for (let i = 0; i < count; i++) if (seen(left + ((right - left) * (i + 0.5)) / count, y)) hits++;
        if (hits === count) return add(start, end);
        if (!hits) return;
      }
      if (end - start <= 1) return;
      let middle = (start + end) >> 1;
      if (/[\uDC00-\uDFFF]/.test(node.data[middle]!) && middle - 1 > start) middle--;
      visit(start, middle);
      visit(middle, end);
    })(0, node.length);
    return runs;
  }
  function shown(node: Text, start: number, end: number, style: CSSStyleDeclaration): string {
    let text = node.data.slice(start, end).replace(/[\u200B\u00AD\uFEFF\uE000-\uF8FF]/g, "");
    if (!/pre|break-spaces/.test(style.whiteSpace)) text = text.replace(/\s+/g, " ");
    if (style.textTransform === "uppercase") text = text.toUpperCase();
    else if (style.textTransform === "lowercase") text = text.toLowerCase();
    return text;
  }
  const lead = (p: Piece, last: Piece | undefined) => (!last ? "" : p.block !== last.block || !p.block ? "\n" : p.node === last.node && p.start !== last.end ? " " : "");
  const join = (pieces: Piece[], text = (p: Piece) => p.text) => pieces.map((p, i) => lead(p, pieces[i - 1]) + text(p)).join("");
  const label = (pieces: Piece[]) => join(pieces).replace(/\s+/g, " ").trim() || null;

  // ---- 可操作的元素 ----
  const ARIA: Record<string, Role> = { button: "button", link: "link", textbox: "textbox", searchbox: "textbox", checkbox: "checkbox", radio: "radio", switch: "switch", slider: "slider", tab: "tab", menuitem: "menuitem", menuitemcheckbox: "menuitem", menuitemradio: "menuitem", option: "option" };
  const INPUT: Record<string, Role> = { button: "button", submit: "button", reset: "button", image: "button", file: "button", checkbox: "checkbox", radio: "radio", range: "slider", password: "password" };
  function roleOf(e: Element, info: Info): Role | null {
    if (e instanceof HTMLInputElement) {
      if (e.type === "hidden") return null;
      if (info.style.getPropertyValue("-webkit-text-security") !== "none") return "password";
      return e.getAttribute("role") === "switch" && e.type === "checkbox" ? "switch" : INPUT[e.type] ?? "textbox";
    }
    if (e instanceof HTMLTextAreaElement) return "textbox";
    if (e instanceof HTMLSelectElement) return "select";
    const aria = ARIA[e.getAttribute("role")?.trim().toLowerCase() ?? ""];
    if (aria) return aria;
    if (e instanceof HTMLButtonElement || (e.tagName === "SUMMARY" && e.parentElement instanceof HTMLDetailsElement)) return "button";
    if (e.tagName.toLowerCase() === "a" && (e.hasAttribute("href") || e.hasAttribute("xlink:href"))) return "link";
    const parent = flatParent(e), above = parent && infos.get(parent);
    if (e instanceof HTMLElement && e.isContentEditable && !(parent instanceof HTMLElement && parent.isContentEditable)) return "textbox";
    // 沒有語意標記、但游標會變成手指的區塊；裡面的子元素不重複列出。
    return info.pointer && !above?.pointer && !above?.interactive && e !== document.documentElement && e !== document.body && !(e instanceof HTMLLabelElement) ? "clickable" : null;
  }
  function rectsOf(e: Element): Rect[] {
    const own: Rect[] = [...e.getClientRects()], display = infos.get(e)?.style.display;
    // 行內元素包著圖片或區塊時，自己的範圍不含內容，要一起算。
    return (display === "inline" || display === "contents" ? [...own, ...children(e).filter((c) => c instanceof Element && infos.has(c)).flatMap((c) => rectsOf(c as Element))] : own).filter((r) => r.right - r.left >= 2 && r.bottom - r.top >= 2);
  }
  function visibleStack(e: Element, rects: Rect[]): Element[] | null {
    for (const r of rects) {
      const left = Math.max(r.left, 0), top = Math.max(r.top, 0), w = Math.min(r.right, width) - left, h = Math.min(r.bottom, height) - top;
      if (w < 1 || h < 1) continue;
      const columns = Math.min(9, Math.max(3, Math.ceil(w / 12))), rows = Math.min(7, Math.max(3, Math.ceil(h / 12)));
      const at = (from: number, size: number, i: number, n: number) => from + Math.min(1, size / 2) + ((size - Math.min(2, size)) * i) / (n - 1);
      for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
        const stack = stackIfVisible(at(left, w, column, columns), at(top, h, row, rows), (x) => contains(e, x));
        if (stack) return stack;
      }
    }
    return null;
  }
  /** 完全沒有畫出任何東西的透明區塊，使用者看不到。 */
  function painted(e: Element, stack: Element[]): boolean {
    const below = backdrop(stack.filter((x) => !contains(e, x))), nodes: Element[] = [e];
    for (let i = 0; i < nodes.length && i < 300; i++) {
      const x = nodes[i]!, info = infos.get(x);
      if (!info) continue;
      if (info.opacity > HIDDEN && info.style.visibility === "visible") {
        const s = info.style, bg = rgba(s.backgroundColor);
        const differs = (c: Rgba) => c[3] > HIDDEN && (!below || !alike(c, below));
        if (/^(IMG|VIDEO|CANVAS|IFRAME|INPUT|TEXTAREA|SELECT|OBJECT|EMBED)$/.test(x.tagName) || x instanceof SVGGeometryElement || x.tagName === "use") return true;
        if (differs(bg) || s.backgroundImage !== "none" || s.boxShadow !== "none") return true;
        if (["Top", "Right", "Bottom", "Left"].some((side) => { const b = s as unknown as Record<string, string>; return parseFloat(b[`border${side}Width`]!) > 0 && b[`border${side}Style`] !== "none" && differs(rgba(b[`border${side}Color`]!)); })) return true;
        if (["::before", "::after"].some((p) => { const q = getComputedStyle(x, p); return !["none", "normal", '""'].includes(q.content) || (q.content === '""' && (rgba(q.backgroundColor)[3] > HIDDEN || q.backgroundImage !== "none" || parseFloat(q.borderTopWidth) > 0)); })) return true;
        if (info.iconFont && x.textContent?.trim()) return true;
      }
      nodes.push(...children(x).filter((c): c is Element => c instanceof Element));
    }
    return false;
  }

  const sheet = new CSSStyleSheet();
  sheet.replaceSync("*{pointer-events:auto!important}"); // 命中測試才不會漏掉或看穿 pointer-events:none 的內容
  const saved = roots.map((r) => [r, [...r.adoptedStyleSheets]] as const);
  try {
    for (const [r, sheets] of saved) r.adoptedStyleSheets = [...sheets, sheet];

    type Slot = { piece: Piece } | { element: Element; role: Role; control: Element; rects: Rect[]; stack: Element[] } | { frame: RawItem };
    const slots: Slot[] = [], inside = new Map<Element, Piece[]>(), listed = new Set<Element>();
    const write = (piece: Piece, parent: Element) => {
      slots.push({ piece });
      for (let e: Element | null = parent; e; e = flatParent(e)) { const list = inside.get(e); if (list) list.push(piece); else inside.set(e, [piece]); }
    };

    for (const node of order) {
      if (node instanceof Text) {
        const parent = flatParent(node), info = parent && infos.get(parent);
        if (!info) continue;
        for (const { start, end } of visibleRuns(node, parent)) {
          const text = shown(node, start, end, info.style);
          if (!text) continue;
          range.setStart(node, start);
          range.setEnd(node, end);
          write({ text, block: info.block, node, start, end, raw: text === node.data ? null : node.data, rect: range.getBoundingClientRect() }, parent);
        }
        continue;
      }
      const info = infos.get(node)!, parent = flatParent(node);
      if (node.tagName === "BR") { write({ text: "\n", block: info.block, node, start: 0, end: 0 }, node); continue; }
      const role = roleOf(node, info);
      info.interactive = role !== null || !!(parent && infos.get(parent)?.interactive);
      if (info.style.visibility !== "visible" || info.opacity <= HIDDEN) continue;

      const frame = frames.indexOf(node);
      if (frame >= 0) {
        const r = node.getBoundingClientRect(), e = node as HTMLIFrameElement, s = info.style;
        const scaleX = r.width / e.offsetWidth, scaleY = r.height / e.offsetHeight;
        if (!(scaleX > 0 && scaleY > 0)) continue;
        const at = { x: r.left + (e.clientLeft + parseFloat(s.paddingLeft)) * scaleX, y: r.top + (e.clientTop + parseFloat(s.paddingTop)) * scaleY, scaleX, scaleY };
        const w = e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), h = e.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
        const cell = 10, columns = Math.ceil(w / cell), rows = Math.ceil(h / cell);
        let bits = "";
        for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
          bits += stackIfVisible(at.x + Math.min((column + 0.5) * cell, w - 0.5) * scaleX, at.y + Math.min((row + 0.5) * cell, h - 0.5) * scaleY, (x) => x === node) ? "1" : "0";
        }
        if (bits.includes("1")) slots.push({ frame: { kind: "frame", frame, at, mask: { cell, columns, bits } } });
        continue;
      }

      // 常見做法：把原生勾選框藏起來，只畫出它的標籤。使用者看到並點擊的是標籤。
      const control = node instanceof HTMLLabelElement && node.control instanceof HTMLInputElement && ["checkbox", "radio", "file"].includes(node.control.type) && !listed.has(node.control) ? node.control : null;
      const hiddenControl = control && !(infos.has(control) && infos.get(control)!.opacity > HIDDEN && infos.get(control)!.style.visibility === "visible" && visibleStack(control, rectsOf(control))) ? control : null;
      const finalRole = role ?? (hiddenControl ? INPUT[hiddenControl.type]! : null);
      if (!finalRole) continue;
      const rects = rectsOf(node), stack = visibleStack(node, rects);
      if (!stack) continue;
      if (hiddenControl) { if (listed.has(hiddenControl)) continue; listed.add(hiddenControl); }
      listed.add(node);
      slots.push({ element: node, role: finalRole, control: hiddenControl ?? node, rects, stack });
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
        const button = node instanceof HTMLInputElement && ["button", "submit", "reset"].includes(node.type);
        const hint = finalRole === "textbox" || finalRole === "password" ? getComputedStyle(node, "::placeholder") : null;
        const text = button ? (rgba(info.style.color)[3] > HIDDEN ? node.value : "") : hint && !node.value && rgba(hint.color)[3] * Number(hint.opacity) > HIDDEN ? node.placeholder : "";
        if (text.trim()) write({ text, block: node, node, start: 0, end: 0, rect: node.getBoundingClientRect() }, node);
      }
    }

    let active = document.hasFocus() ? document.activeElement : null;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;

    const items: RawItem[] = [];
    let run: Piece[] = [];
    const flush = () => { if (run.length) items.push({ kind: "text", pieces: run.map((p, i) => ({ at: p.block ? pathOf(p.block) : "?", lead: lead(p, run[i - 1]), text: p.text, raw: p.raw ?? null, box: p.rect ? { x: p.rect.x, y: p.rect.y, width: p.rect.width, height: p.rect.height } : null })) }); run = []; };
    for (const slot of slots) {
      if ("piece" in slot) { run.push(slot.piece); continue; }
      if ("frame" in slot) { flush(); items.push(slot.frame); continue; }
      const { element: e, role, control, rects, stack } = slot;
      const field = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement;
      let name = label(inside.get(e) ?? []), value: string | null = null, options: string[] | null = null;
      if (field && e === control) {
        const labels = [...(control.labels ?? [])].map((l) => label((inside.get(l) ?? []).filter((p) => p.node !== control))).filter(Boolean);
        if (!(control instanceof HTMLInputElement && INPUT[control.type] === "button") && labels.length) name = labels.join(" ");
        const readable = rgba(infos.get(e)!.style.color)[3] > HIDDEN;
        if (control instanceof HTMLSelectElement) {
          value = readable ? [...control.selectedOptions].map((o) => o.label.trim()).join("、") || null : null;
          const r = control.getBoundingClientRect();
          // 直接攤開的清單，選項本來就看得到；下拉選單則要點開後才提供。
          if (control.multiple || control.size > 1) options = [...control.options].filter((o) => { const b = o.getBoundingClientRect(), y = (b.top + b.bottom) / 2; return b.height > 0 && y > r.top && y < r.bottom && y > 0 && y < height; }).map((o) => o.label.trim());
        } else if ((role === "textbox" || role === "slider") && readable) value = control.value || null;
      } else if (role === "textbox") { value = name; name = null; }
      if (name === null && value === null && !field && !painted(e, stack)) continue;

      const on = (attribute: string) => control.getAttribute(attribute) === "true", states: RawElement["states"] = [];
      if (e === active || control === active) states.push("focused");
      if (["checkbox", "radio", "switch"].includes(role) && (control instanceof HTMLInputElement ? control.checked : on("aria-checked"))) states.push("checked");
      if ((role === "tab" || role === "option") && on("aria-selected")) states.push("selected");
      if (on("aria-expanded") || (e.tagName === "SUMMARY" && (e.parentElement as HTMLDetailsElement).open)) states.push("expanded");
      if (on("aria-pressed")) states.push("pressed");
      const x = Math.min(...rects.map((r) => r.left)), y = Math.min(...rects.map((r) => r.top));
      items.push({ kind: "element", element: {
        role, label: name, box: { x, y, width: Math.max(...rects.map((r) => r.right)) - x, height: Math.max(...rects.map((r) => r.bottom)) - y },
        enabled: !control.matches(":disabled") && !on("aria-disabled"), states, value, options, newPassword: role === "password" && control.getAttribute("autocomplete") === "new-password",
      }, meta: {
        at: pathOf(e), region: regionOf(e), filled: control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement ? control.value.length : 0,
        rawLabel: inside.get(e)?.some((p) => p.raw) ? join(inside.get(e)!, (p) => p.raw ?? p.text) : null,
        choices: control instanceof HTMLSelectElement && !options ? [...control.options].filter((o) => !o.hidden).slice(0, 200).map((o) => o.label.trim()) : null,
      } });
    }
    flush();

    // 開啟中的彈窗與選單，只用畫面上看得到的字命名；另記內層容器的捲動位置。
    const LAYER: Record<string, string> = { dialog: "彈窗", alertdialog: "彈窗", menu: "選單", listbox: "選單" };
    const layers: string[] = [], scrollers: RawPage["scrollers"] = [];
    for (const [e, info] of infos) {
      if (info.style.overflow !== "visible" && e !== document.documentElement && (e.scrollTop || e.scrollLeft)) scrollers.push({ at: pathOf(e), x: Math.round(e.scrollLeft), y: Math.round(e.scrollTop) });
      const kind = e instanceof HTMLDialogElement && e.open ? "彈窗" : LAYER[e.getAttribute("role") ?? ""] ?? (e.getAttribute("aria-modal") === "true" ? "彈窗" : e.matches(":popover-open") ? "浮動視窗" : null);
      if (!kind || e instanceof HTMLSelectElement || info.style.visibility !== "visible" || info.opacity <= HIDDEN || !visibleStack(e, rectsOf(e))) continue;
      const name = join(inside.get(e) ?? []).trim().split("\n")[0]!.trim();
      layers.push(name ? `${kind}：${name}` : kind);
    }

    const page = document.scrollingElement ?? document.documentElement;
    const styles = [document.documentElement, document.body].filter(Boolean).map((e) => getComputedStyle(e));
    const lockedX = styles.some((s) => /hidden|clip/.test(s.overflowX)), lockedY = styles.some((s) => /hidden|clip/.test(s.overflowY));
    return {
      items, layers, scrollers, title: document.title, loaded: document.readyState === "complete",
      scroll: { x: Math.max(0, Math.round(scrollX)), y: Math.max(0, Math.round(scrollY)) },
      canScroll: {
        up: !lockedY && page.scrollTop > 1, down: !lockedY && page.scrollTop + page.clientHeight < page.scrollHeight - 1,
        left: !lockedX && page.scrollLeft > 1, right: !lockedX && page.scrollLeft + page.clientWidth < page.scrollWidth - 1,
      },
    };
  } finally {
    for (const [r, sheets] of saved) r.adoptedStyleSheets = [...sheets];
  }
}
