// 送出操作前，在網頁裡確認目標位置與真正會收到操作的元素。和 collect() 一樣會轉成文字送進瀏覽器，不能引用外部內容。
// 只讀取，不修改網頁；結果只供執行器使用，不得交給模型。

export type Link = { at: string; text: string; interactive: boolean };
export type Query =
  /** 某元素在視窗內真的收得到操作的點，離中心近的在前。 */
  | { op: "aim"; at: string }
  /** 某一點由內到外的元素；落在 iframe 時回傳它的編號與內部座標。 */
  | { op: "hit"; x: number; y: number; frames: (Node | null)[] }
  /** 目前焦點由內到外的元素，以及按 Enter 會觸發的送出按鈕。 */
  | { op: "focus"; frames: (Node | null)[] };
export type Inspected = { points: { x: number; y: number }[]; chain: Link[]; submits: string[]; frame: number; x: number; y: number };

/** 依 collect() 記下的位置找回元素。 */
export function locate(at: string): Element | null {
  let e: Element | null = document.documentElement;
  for (const [, kind, index] of at.matchAll(/([/^])(\d+)/g)) e = (kind === "^" ? e?.shadowRoot : e)?.children[Number(index)] ?? null;
  return e;
}

export function inspect(query: Query): Inspected {
  const out: Inspected = { points: [], chain: [], submits: [], frame: -1, x: 0, y: 0 };
  const up = (n: Element): Element | null => n.assignedSlot ?? (n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentElement);
  const pathOf = (e: Element): string => {
    const parent = e.parentNode;
    if (parent instanceof ShadowRoot) return `${pathOf(parent.host)}^${[...parent.children].indexOf(e)}`;
    return parent instanceof Element ? `${pathOf(parent)}/${[...parent.children].indexOf(e)}` : "";
  };
  const textOf = (e: Element): string => (e instanceof HTMLInputElement ? (["button", "submit", "reset"].includes(e.type) ? e.value || (e.type === "submit" ? "提交" : "") : "") : e instanceof HTMLElement ? e.innerText : e.textContent ?? "").slice(0, 2000);
  const INTERACTIVE = "a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=checkbox],[role=radio],[role=switch],[onclick]";
  const deepest = (x: number, y: number): Element | null => {
    let e = document.elementFromPoint(x, y);
    while (e?.shadowRoot) { const inner = e.shadowRoot.elementFromPoint(x, y); if (!inner || inner === e) break; e = inner; }
    return e;
  };
  const chain = (from: Element | null): Link[] => {
    const links: Link[] = [];
    const add = (e: Element) => { const interactive = e.matches(INTERACTIVE) || getComputedStyle(e).cursor === "pointer"; links.push({ at: pathOf(e), text: interactive ? textOf(e) : "", interactive }); };
    for (let e = from; e && e !== document.documentElement; e = up(e)) { add(e); if (e instanceof HTMLLabelElement && e.control) add(e.control); }
    return links;
  };

  if (query.op === "aim") {
    let target: Element | null = document.documentElement;
    for (const [, kind, index] of query.at.matchAll(/([/^])(\d+)/g)) target = (kind === "^" ? target?.shadowRoot : target)?.children[Number(index)] ?? null;
    if (!target) return out;
    // 行內元素包著區塊時，自己的範圍不含內容，和 collect() 一樣一起算。
    const rects = (e: Element): DOMRect[] => { const own = [...e.getClientRects()]; return /^(inline|contents)$/.test(getComputedStyle(e).display) ? [...own, ...[...e.children].flatMap(rects)] : own; };
    const all = rects(target).filter((r) => r.width >= 2 && r.height >= 2);
    if (!all.length) return out;
    const left = Math.max(0, Math.min(...all.map((r) => r.left))), top = Math.max(0, Math.min(...all.map((r) => r.top)));
    const right = Math.min(innerWidth, Math.max(...all.map((r) => r.right))), bottom = Math.min(innerHeight, Math.max(...all.map((r) => r.bottom)));
    if (right <= left || bottom <= top) return out;
    const cx = (left + right) / 2, cy = (top + bottom) / 2, points = [{ x: cx, y: cy }];
    for (let row = 0; row < 7; row++) for (let column = 0; column < 9; column++) points.push({ x: left + ((right - left) * (column + 0.5)) / 9, y: top + ((bottom - top) * (row + 0.5)) / 7 });
    points.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
    const labelled = (e: Element) => target instanceof HTMLLabelElement && target.control === e;
    out.points = points.filter(({ x, y }) => {
      const hit = deepest(x, y);
      for (let e = hit; e; e = up(e)) if (e === target || labelled(e)) return true;
      // 看不見的原生控制項常疊在自訂外觀上，真正收到點擊的就是它。
      return !!hit?.matches("input,select,textarea,button,a[href],label");
    }).slice(0, 6);
    return out;
  }
  if (query.op === "hit") {
    const e = deepest(query.x, query.y), frame = e ? query.frames.indexOf(e) : -1;
    if (e && frame >= 0) {
      const r = e.getBoundingClientRect(), f = e as HTMLIFrameElement, s = getComputedStyle(f);
      return { ...out, frame, x: (query.x - r.left) / (r.width / f.offsetWidth) - f.clientLeft - parseFloat(s.paddingLeft), y: (query.y - r.top) / (r.height / f.offsetHeight) - f.clientTop - parseFloat(s.paddingTop) };
    }
    return { ...out, chain: chain(e) };
  }
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  const frame = active ? query.frames.indexOf(active) : -1;
  if (frame >= 0) return { ...out, frame };
  if (!active || active === document.body) return out;
  // 在欄位按 Enter 等於按下表單的第一個送出按鈕，即使它在畫面外。
  const form = active instanceof HTMLInputElement || active instanceof HTMLSelectElement ? active.form : null;
  const submit = form && [...form.elements].find((e) => (e instanceof HTMLButtonElement && e.type === "submit") || (e instanceof HTMLInputElement && ["submit", "image"].includes(e.type)));
  return { ...out, chain: chain(active), submits: submit ? [textOf(submit)] : [] };
}
