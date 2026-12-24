// 圖表統計、座標與顯示名稱的唯一實作，線上報告、離線報告與後端共用。
// 規則同 contracts/scripts/derive.mjs。這個檔案會進瀏覽器，不得匯入 Node 模組或 derive.ts。
import type { ActionEvent } from "./generated/action-event.schema.d.ts";
import type { ChartData } from "./generated/chart.schema.d.ts";
import type { Evidence } from "./generated/evidence.schema.d.ts";
import type { Project } from "./generated/project.schema.d.ts";
import type { TaskAttempt } from "./generated/task-attempt.schema.d.ts";

type Point = { x: number; y: number };
type Size = { width: number; height: number };

// 座標：視窗 CSS px → 截圖 px → 顯示 px；頁面座標另加捲動。
export const toImage = (p: Point, viewport: Size, image: Size): Point => ({ x: (p.x * image.width) / viewport.width, y: (p.y * image.height) / viewport.height });
export const toDisplay = (p: Point, viewport: Size, shown: Size): Point => ({ x: (p.x * shown.width) / viewport.width, y: (p.y * shown.height) / viewport.height });
export const toPage = (p: Point, scroll: Point): Point => ({ x: p.x + scroll.x, y: p.y + scroll.y });

type ChartSource = { attempts: TaskAttempt[]; actions: ActionEvent[]; evidence: Evidence[] };

// 只算 phase=task、kind=click、dispatched=true 的事件，一筆算一次（連點兩下也算一次）。
export function chartData({ attempts, actions, evidence }: ChartSource, filter: ChartData["filter"]): ChartData {
  const orders = new Map(attempts.map((a) => [a.attemptId, a.order]));
  const order = (x: { attemptId: string }) => orders.get(x.attemptId) ?? NaN;
  const inScope = (x: { phase: string; personaId: string; taskId: string }) =>
    x.phase === "task" && filter.personaIds.includes(x.personaId) && filter.taskIds.includes(x.taskId);
  const shots = evidence.filter(inScope).sort((a, b) =>
    order(a) - order(b) || (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0) || (a.evidenceId < b.evidenceId ? -1 : 1));
  const clicks = actions.filter((a) => inScope(a) && a.kind === "click" && a.dispatched)
    .sort((a, b) => order(a) - order(b) || a.sequence - b.sequence);
  const uniq = (xs: string[]) => [...new Set(xs)].sort();
  const groups = new Map<string, ChartData["groups"][number]>();
  for (const e of shots) {
    if (groups.has(e.screenGroupId)) continue;
    const own = clicks.filter((c) => c.click?.screenGroupId === e.screenGroupId);
    groups.set(e.screenGroupId, {
      screenGroupId: e.screenGroupId, pageKey: e.state.pageKey, pageTitle: e.pageTitle, openLayers: e.state.openLayers, viewport: e.viewport, scroll: e.scroll,
      representativeEvidenceId: e.evidenceId, clickActionIds: own.map((c) => c.actionId), clickCount: own.length,
      personaIds: uniq(own.map((c) => c.personaId)), taskIds: uniq(own.map((c) => c.taskId)),
    });
  }
  return {
    metric: "agent_click_density", filter, groups: [...groups.values()],
    totals: { clickCount: clicks.length, personaCount: new Set(clicks.map((c) => c.personaId)).size, taskCount: new Set(clicks.map((c) => c.taskId)).size },
  };
}

export const projectDisplayName = (project: Pick<Project, "name" | "url">): string => project.name ?? new URL(project.url).host;

// 畫面群組名稱：分頁標題（沒有就用路徑），加上捲動位置與開啟的彈窗，讓同一頁的不同狀態分得開。
export const screenGroupLabel = (g: Pick<ChartData["groups"][number], "pageTitle" | "pageKey" | "openLayers"> & { scroll: Point }): string =>
  [g.pageTitle ?? new URL(g.pageKey).pathname, g.scroll.y > 0 && `往下捲 ${g.scroll.y} px`, g.openLayers.length > 0 && `開啟：${g.openLayers.join("、")}`].filter(Boolean).join("・");

// Agent 點擊密度：每次點擊權重 1，高斯半徑 40 CSS px（標準差為半徑的一半，與 CSS 模糊半徑的定義相同）。
// max 是這張畫面的最大值，也是顏色上限；同一點每點一次加 1。沒有點擊時 max 為 0，不可畫熱度。
export const DENSITY = { radius: 40, cell: 4 };
export type Density = { columns: number; rows: number; values: Float64Array; max: number };
export function clickDensity(points: Point[], viewport: Size): Density {
  const { radius, cell } = DENSITY, sigma = radius / 2, reach = sigma * 4;
  const columns = Math.ceil(viewport.width / cell), rows = Math.ceil(viewport.height / cell), values = new Float64Array(columns * rows);
  const weight = (dx: number, dy: number) => Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
  const spots = new Map<string, Point & { count: number }>();
  for (const { x, y } of points) {
    const spot = spots.get(`${x},${y}`);
    if (spot) spot.count++; else spots.set(`${x},${y}`, { x, y, count: 1 });
  }
  for (const s of spots.values()) {
    const lastRow = Math.min(rows - 1, Math.floor((s.y + reach) / cell)), lastColumn = Math.min(columns - 1, Math.floor((s.x + reach) / cell));
    for (let r = Math.max(0, Math.floor((s.y - reach) / cell)); r <= lastRow; r++)
      for (let c = Math.max(0, Math.floor((s.x - reach) / cell)); c <= lastColumn; c++)
        values[r * columns + c]! += s.count * weight((c + 0.5) * cell - s.x, (r + 0.5) * cell - s.y);
  }
  // 格子中心不一定剛好落在點擊位置，所以點擊位置本身也要算，最大值才不會偏低。
  let max = 0;
  for (const v of values) if (v > max) max = v;
  for (const a of spots.values()) {
    let v = 0;
    for (const b of spots.values()) v += b.count * weight(a.x - b.x, a.y - b.y);
    if (v > max) max = v;
  }
  return { columns, rows, values, max };
}
