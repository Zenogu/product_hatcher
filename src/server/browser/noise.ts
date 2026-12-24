// 找出沒有操作也會自己改變的區塊（時鐘、輪播、廣告）。進展的判定本身在 src/shared/derive.ts，這裡只決定哪些內容要排除。
//
// 證據一存就不能改，所以雜訊不是「刪掉」，而是固定成上一份證據裡的內容：前後兩份指紋才會用同樣的基準比較。
import type { Snapshot } from "./snapshot.ts";

/** 同一區塊要自己改變這麼多次才算雜訊。只變一次的多半是較慢載入的內容，不能忽略。 */
const REPEATS = 2;
type Shot = Pick<Snapshot, "url" | "content" | "layers" | "regions">;
/** value：固定的內容，null 表示當時不在畫面上；flicker：會自己出現又消失。 */
type Frozen = { value: string | null; flicker: boolean };
type PageNoise = { counts: Map<string, number>; frozen: Map<string, Frozen>; base: ReadonlyMap<string, string> | null };

export class Noise {
  private pages = new Map<string, PageNoise>();
  private page(url: string): PageNoise {
    let p = this.pages.get(url);
    if (!p) this.pages.set(url, p = { counts: new Map(), frozen: new Map(), base: null });
    return p;
  }
  /** 改變了、而且不是已知雜訊的區塊；網址、捲動或彈窗不同時回 null，代表整個畫面都換了。 */
  changed(a: Shot, b: Shot): string[] | null {
    if (a.url !== b.url || a.content.scroll.x !== b.content.scroll.x || a.content.scroll.y !== b.content.scroll.y || a.layers.length !== b.layers.length) return null;
    const { frozen } = this.page(a.url), keys = new Set([...a.regions.keys(), ...b.regions.keys()]);
    return [...keys].filter((k) => a.regions.get(k) !== b.regions.get(k) && !(frozen.has(k) && (frozen.get(k)!.flicker || (a.regions.has(k) && b.regions.has(k)))));
  }
  same(a: Shot, b: Shot): boolean { return this.changed(a, b)?.length === 0; }

  /** 記下沒有操作時的一次改變。 */
  selfChange(url: string, keys: readonly string[], a: Shot, b: Shot): void {
    const p = this.page(url);
    for (const key of keys) {
      const count = (p.counts.get(key) ?? 0) + 1;
      p.counts.set(key, count);
      if (count >= REPEATS) this.freeze(url, key, a, b);
    }
  }
  private freeze(url: string, key: string, a: Shot, b: Shot): void {
    const p = this.page(url), flicker = !a.regions.has(key) || !b.regions.has(key), known = p.frozen.get(key);
    if (known) known.flicker ||= flicker;
    else p.frozen.set(key, { value: (p.base ? p.base.get(key) ?? (flicker ? undefined : b.regions.get(key)) : b.regions.get(key)) ?? null, flicker });
  }
  /** 等到時限仍在變動：最近三次取樣之間變了兩次以上的區塊就是雜訊。 */
  settleTimeout(shots: readonly Shot[]): void {
    const recent = shots.slice(-4), counts = new Map<string, number>();
    for (let i = 1; i < recent.length; i++) for (const key of this.changed(recent[i - 1]!, recent[i]!) ?? []) counts.set(key, (counts.get(key) ?? 0) + 1);
    const [a, b] = recent.slice(-2);
    if (a && b) for (const [key, count] of counts) if (count >= REPEATS) this.freeze(b.url, key, a, b);
  }

  /** 要放進 progressSha256 的區塊內容，以及這個畫面排除了幾塊。 */
  fingerprint(shot: Shot): { regions: Record<string, string>; noiseCount: number } {
    const { frozen } = this.page(shot.url), regions: Record<string, string> = Object.fromEntries(shot.regions);
    let noiseCount = 0;
    for (const [key, { value, flicker }] of frozen) {
      if (!flicker && !shot.regions.has(key)) continue;
      noiseCount++;
      if (value === null) delete regions[key]; else regions[key] = value;
    }
    return { regions, noiseCount };
  }
  /** 這個畫面已存成證據，之後以它為比較基準。 */
  saved(shot: Shot): void { this.page(shot.url).base = shot.regions; }
}
