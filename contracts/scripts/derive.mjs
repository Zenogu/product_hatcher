// 契約的參考演算法：標準化雜湊、畫面分組、同一動作、無進展、座標與圖表統計。
// 產品實作必須與這裡的結果一致；說明見 docs/architecture/。
import { createHash } from "node:crypto";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// 物件鍵依 UTF-16 碼元遞增排序、無空白；陣列保留順序。
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export const hashJson = (value) => sha256(canonical(value));

// 三個確認點各自雜湊的內容。
export const personaSetContentHash = (s) => hashJson({ projectVersion: s.projectVersion, personas: s.personas });
export const taskSpecContentHash = (s) =>
  hashJson({ projectVersion: s.projectVersion, personaSetId: s.personaSetId, personaSetVersion: s.personaSetVersion, tasks: s.tasks });
export const planContentHash = (p) =>
  hashJson({ analysisSha256: p.analysisSha256, sourceManifestSha256: p.sourceManifestSha256, items: p.items });
export const analysisHash = (a) => hashJson({ issues: a.issues, observations: a.observations });

// 畫面分組：完全相同的鍵才同組，沒有「差不多就算同組」。
export const stateKeyHash = (e) =>
  hashJson({ pageKey: e.state.pageKey, openLayers: e.state.openLayers, layoutSha256: e.state.layoutSha256, viewport: e.viewport, scroll: e.scroll });
export const screenGroupId = (stateKeySha256) => `sgr_${stateKeySha256.slice(0, 16)}`;

const cell = (n) => Math.floor(n / 16);
// 同一動作：種類、頁面、目標（以頁面座標定位）與參數都相同。
export function sameActionKey(action, before) {
  const { targeting, requestedPoint, ...params } = action.params;
  let target = null;
  if (targeting === "point") target = { cellX: cell(requestedPoint.x + before.scroll.x), cellY: cell(requestedPoint.y + before.scroll.y) };
  else if (action.target) {
    const { role, label, box } = action.target;
    target = { role, label, at: box && [Math.round(box.x + before.scroll.x), Math.round(box.y + before.scroll.y), Math.round(box.width), Math.round(box.height)] };
  }
  return hashJson({ kind: action.kind, pageKey: before.state.pageKey, target, params });
}
// 連續無進展次數。prev 為同一 attempt、同一 phase 的前一動作。
export function nextStreak(prev, action) {
  if (action.stateChanged !== false) return 0;
  return prev && prev.stateChanged === false && prev.sameActionKey === action.sameActionKey ? prev.noProgressStreak + 1 : 1;
}

// 座標：視窗 CSS px → 截圖 px → 顯示 px；頁面座標另加捲動。
export const toImage = (p, viewport, image) => ({ x: (p.x * image.width) / viewport.width, y: (p.y * image.height) / viewport.height });
export const toDisplay = (p, viewport, shown) => ({ x: (p.x * shown.width) / viewport.width, y: (p.y * shown.height) / viewport.height });
export const toPage = (p, scroll) => ({ x: p.x + scroll.x, y: p.y + scroll.y });

// 圖表唯一規則：只算 phase=task、kind=click、dispatched=true 的事件，一筆算一次（連點兩下也算一次）。
export function chartData({ attempts, actions, evidence }, filter) {
  const order = new Map(attempts.map((a) => [a.attemptId, a.order]));
  const inScope = (x) => x.phase === "task" && filter.personaIds.includes(x.personaId) && filter.taskIds.includes(x.taskId);
  const shots = evidence.filter(inScope).sort((a, b) =>
    order.get(a.attemptId) - order.get(b.attemptId) || (a.capturedAt < b.capturedAt ? -1 : a.capturedAt > b.capturedAt ? 1 : 0) || (a.evidenceId < b.evidenceId ? -1 : 1));
  const clicks = actions.filter((a) => inScope(a) && a.kind === "click" && a.dispatched)
    .sort((a, b) => order.get(a.attemptId) - order.get(b.attemptId) || a.sequence - b.sequence);
  const uniq = (xs) => [...new Set(xs)].sort();
  const groups = new Map();
  for (const e of shots) {
    if (groups.has(e.screenGroupId)) continue;
    const own = clicks.filter((c) => c.click.screenGroupId === e.screenGroupId);
    groups.set(e.screenGroupId, {
      screenGroupId: e.screenGroupId, pageKey: e.state.pageKey, openLayers: e.state.openLayers, viewport: e.viewport, scroll: e.scroll,
      representativeEvidenceId: e.evidenceId, clickActionIds: own.map((c) => c.actionId), clickCount: own.length,
      personaIds: uniq(own.map((c) => c.personaId)), taskIds: uniq(own.map((c) => c.taskId)),
    });
  }
  return {
    metric: "agent_click_density", filter, groups: [...groups.values()],
    totals: { clickCount: clicks.length, personaCount: new Set(clicks.map((c) => c.personaId)).size, taskCount: new Set(clicks.map((c) => c.taskId)).size },
  };
}
