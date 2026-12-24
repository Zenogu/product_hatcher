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
  hashJson({ projectVersion: s.projectVersion, personaSetId: s.personaSetId, personaSetVersion: s.personaSetVersion, tasks: s.tasks, reviewItems: s.reviewItems });
export const planContentHash = (p) =>
  hashJson({ analysisSha256: p.analysisSha256, baseRevisionId: p.baseRevisionId, baseManifestSha256: p.baseManifestSha256, adjustment: p.adjustment, items: p.items, notPlanned: p.notPlanned });
export const analysisHash = (a) => hashJson({ issues: a.issues, observations: a.observations });

// 畫面分組：完全相同的鍵才同組，沒有「差不多就算同組」。
export const stateKeyHash = (e) =>
  hashJson({ pageKey: e.state.pageKey, openLayers: e.state.openLayers, layoutSha256: e.state.layoutSha256, viewport: e.viewport, scroll: e.scroll });
export const screenGroupId = (stateKeySha256) => `sgr_${stateKeySha256.slice(0, 16)}`;

const cell = (n) => Math.floor(n / 16);
// 同一動作：種類、頁面、目標（以頁面座標定位）與參數都相同。
// 點擊落在可辨識的元素上就以元素為目標（不論用編號或座標指定）；辨識不到元素才用 16×16 px 格子。
// 捲動不比較距離；輸入文字先統一 Unicode（NFC）並去除前後空白。press_key 的 target 是當時的焦點元素。
export function sameActionKey(action, before) {
  const { targeting, requestedPoint, amountPx, ...params } = action.params;
  if (typeof params.text === "string") params.text = params.text.normalize("NFC").trim();
  let target = null;
  if (targeting === "point" && !action.target) target = { cellX: cell(requestedPoint.x + before.scroll.x), cellY: cell(requestedPoint.y + before.scroll.y) };
  else if (action.target) {
    const { role, label, box } = action.target;
    target = { role, label, at: box && [Math.round(box.x + before.scroll.x), Math.round(box.y + before.scroll.y), Math.round(box.width), Math.round(box.height)] };
  }
  return hashJson({ kind: action.kind, pageKey: before.state.pageKey, target, params });
}
// 進展與連續無進展次數。steps 為同一 attempt、同一 phase 依序的操作：
// { key, before, after, failed?, ambiguous? }；before／after 是 progressSha256，after 為 null 表示未穩定或取不到。
export function replayProgress(steps) {
  let last = null, seen = new Set(), streak = 0;
  return steps.map(({ key, before, after, failed = false, ambiguous = false }) => {
    const same = key === last;
    if (!same) seen = new Set();
    const progressResult = failed ? "no_progress"
      : after === null || ambiguous ? "indeterminate"
      : after === before || seen.has(after) ? "no_progress" : "progress";
    if (progressResult === "progress") streak = 0;
    else if (progressResult === "no_progress") streak = same ? streak + 1 : 1;
    else if (!same) streak = 0;
    if (after !== null) seen.add(after);
    last = key;
    return { progressResult, noProgressStreak: streak };
  });
}
// ActionEvent → replayProgress 的輸入。沒有可辨識元素的點擊或懸停（例如 canvas），
// 狀態相同但截圖不同時無法判定，不當成沒有進展。
export const progressSteps = (actions, evidenceById) => actions.map((a) => {
  const before = evidenceById.get(a.beforeEvidenceId), after = a.settled ? evidenceById.get(a.afterEvidenceId) : null;
  return {
    key: a.sameActionKey, before: before?.progressSha256, after: a.status === "unknown" ? null : after?.progressSha256 ?? null, failed: ["failed", "rejected"].includes(a.status),
    ambiguous: !!after && ["click", "hover"].includes(a.kind) && !a.target && before?.progressSha256 === after.progressSha256 && before?.sha256 !== after.sha256,
  };
});

// 有進展、但回到本任務先前看過的狀態（捲動除外），視為走錯後返回。
export function returnedActionIds(actions, evidenceById) {
  const seen = new Set(), out = new Set();
  for (const a of actions) {
    const before = evidenceById.get(a.beforeEvidenceId)?.progressSha256, after = a.settled ? evidenceById.get(a.afterEvidenceId)?.progressSha256 : null;
    if (before) seen.add(before);
    if (after && a.kind !== "scroll" && a.progressResult === "progress" && seen.has(after)) out.add(a.actionId);
    if (after) seen.add(after);
  }
  return out;
}
// 走不通次數 = 沒有進展的不同動作數 ＋ 走錯後返回的次數。
export const deadEndCount = (actions, evidenceById) =>
  new Set(actions.filter((a) => a.progressResult === "no_progress").map((a) => a.sameActionKey)).size + returnedActionIds(actions, evidenceById).size;
// 首次過早回報做不到會被退回；之後沒有新操作又再次回報，就接受並標示 early_give_up。
export const acceptGiveUp = ({ deadEndCount, giveUpAfter, rejectedSinceLastAction }) => deadEndCount >= giveUpAfter || rejectedSinceLastAction;

export const maxModelTurns = (task, limits) => task.maxActions * limits.modelTurnsPerAction + limits.extraModelTurns;

// 問題等級中可由程式計算的部分。門檻為候選值，T12 校準後固定。
export const FRICTION = { majorExtraActions: 3, majorNoProgressStreak: 2 };
export function frictionLevel({ extraActions, maxNoProgressStreak }) {
  if (extraActions >= FRICTION.majorExtraActions || maxNoProgressStreak >= FRICTION.majorNoProgressStreak) return "major";
  return extraActions >= 1 ? "minor" : null;
}
// related：同一個 attempt 內歸因於某問題的操作；all：該 attempt 的全部操作。
export function friction(related, all, evidenceById) {
  const back = returnedActionIds(all, evidenceById);
  return { extraActions: related.filter((a) => a.progressResult === "no_progress" || back.has(a.actionId)).length, maxNoProgressStreak: Math.max(0, ...related.map((a) => a.noProgressStreak)) };
}

// 六位 Persona 的策略差異。catalog 為 persona-strategy.v1.json；回傳問題清單，空陣列代表通過。
export function diversityProblems(strategies, catalog) {
  const names = catalog.fields.map((f) => f.field), out = [];
  if (strategies.length !== 6) out.push("必須剛好六位");
  strategies.forEach((s, i) => catalog.fields.forEach((f) => { if (!f.options.some((o) => o.value === s[f.field])) out.push(`第 ${i + 1} 位的 ${f.field} 不是固定選項`); }));
  strategies.forEach((a, i) => strategies.slice(i + 1).forEach((b, j) => {
    if (names.filter((n) => a[n] !== b[n]).length < catalog.minDifferentFieldsPerPair) out.push(`第 ${i + 1} 與第 ${i + j + 2} 位的策略差異不足`);
  }));
  for (const n of names) if (new Set(strategies.map((s) => s[n])).size < catalog.minValuesPerField) out.push(`${n} 六位都相同`);
  return out;
}
export const strategyRuleTexts = (strategy, catalog) => catalog.fields.map((f) => f.options.find((o) => o.value === strategy[f.field]).ruleText.replace("{n}", strategy[f.field]));

// 任務結果的唯一順序：完成 → 執行錯誤 → 條件不足 → 未完成。
// reasons：{ blocked: [...], error: [...] }，取自 common.schema.json 的列舉。
export function deriveOutcome({ scheduleStatus = "finished", stopReason, judgmentStatus, judgment, judgmentError = null }, reasons) {
  if (scheduleStatus !== "finished") return { outcome: null, outcomeReason: null };
  const verdicts = judgmentStatus === "judged" ? judgment.criteria.map((c) => c.verdict) : [];
  if (verdicts.length && verdicts.every((v) => v === "met")) return { outcome: "completed", outcomeReason: "success_criteria_met" };
  if (reasons.error.includes(stopReason)) return { outcome: "execution_error", outcomeReason: stopReason };
  if (judgmentStatus === "failed") return { outcome: "execution_error", outcomeReason: judgmentError };
  if (reasons.blocked.includes(stopReason)) return { outcome: "blocked_precondition", outcomeReason: stopReason };
  if (judgmentStatus !== "judged") return null;
  if (judgment.blockedReason) return { outcome: "blocked_precondition", outcomeReason: judgment.blockedReason };
  const claimed = verdicts.includes("not_met") ? "success_not_met" : "success_unverified";
  return { outcome: "not_completed", outcomeReason: { persona_claimed_completed: claimed, persona_reported_blocked: "blocked_claim_unverified" }[stopReason] ?? stopReason };
}
// 需要人工複查的原因。citation_check_failed 只能由複核步驟寫入，這裡不計算。
// 修改版的預覽缺少正式網站的功能時，未完成不能直接歸咎於介面。
export function deriveReviewReasons({ outcome, stopReason, judgment, deadEndCount, previewLimits = [] }, giveUpAfter) {
  if (outcome !== "not_completed") return [];
  return [
    judgment.criteria.some((c) => c.verdict === "uncertain") && "criterion_uncertain",
    stopReason === "persona_gave_up" && deadEndCount < giveUpAfter && "early_give_up",
    stopReason === "model_turn_limit_reached" && "model_turn_limit",
    stopReason === "persona_reported_blocked" && "blocked_claim_unverified",
    previewLimits.length > 0 && "preview_limited",
  ].filter(Boolean);
}
// 交給判定模型的停止原因：隱藏 Persona 的主張。
export const judgeStopReason = (stopReason) => (stopReason.startsWith("persona_") ? "persona_ended" : stopReason);
const squash = (s) => s.replace(/\s+/g, " ").trim();
export const quoteFound = (quote, evidence) => evidence.some((e) => squash(e.visibleText).includes(squash(quote)));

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

// ---- 顯示名稱 ----
export const projectDisplayName = (project) => project.name ?? new URL(project.url).host;
// 畫面群組名稱：分頁標題（沒有就用路徑），加上捲動位置與開啟的彈窗，讓同一頁的不同狀態分得開。
export const screenGroupLabel = (g) => [g.pageTitle ?? new URL(g.pageKey).pathname, g.scroll.y > 0 && `往下捲 ${g.scroll.y} px`, g.openLayers.length && `開啟：${g.openLayers.join("、")}`].filter(Boolean).join("・");

// 歷次測試清單的一列，全部由 Run、TaskAttempt、Analysis 計算，不另存。
export function runSummary({ run, attempts, analysis }) {
  const count = (test) => attempts.filter(test).length, outcomes = ["completed", "not_completed", "blocked_precondition", "execution_error"];
  const counts = { ...Object.fromEntries(outcomes.map((o) => [o, count((a) => a.outcome === o)])), interrupted: count((a) => a.scheduleStatus === "interrupted"), not_run: count((a) => a.scheduleStatus === "not_run"), pending: count((a) => ["pending", "running"].includes(a.scheduleStatus)) };
  return { runId: run.runId, projectId: run.projectId, status: run.status, analysisStatus: run.analysisStatus, createdAt: run.createdAt, endedAt: run.endedAt, target: run.snapshot.target, baseRunId: run.comparison?.baseRunId ?? null,
    completeness: !["stopped", "completed", "failed"].includes(run.status) ? null : counts.interrupted + counts.not_run ? "partial" : "full", counts, needsReviewCount: count((a) => a.reviewReasons.length > 0), issueCount: analysis.status === "completed" ? analysis.issues.length : null };
}

// ---- 修改副本與預覽 ----
export const PREVIEW_ORIGIN = "http://127.0.0.1:4312";
// 本產品自己的位址（4310～4312）。使用者輸入的網址、任務起始頁與允許網站都不可指向這裡。
// 只看字面；其他主機名稱解析到本機時，由執行器在連線時擋下。
export function isProductAddress(url) {
  const { hostname, port } = new URL(url), host = hostname.replace(/\.$/, "");
  return ["4310", "4311", "4312"].includes(port) && (host === "localhost" || host.endsWith(".localhost") || /^127\./.test(host) || ["0.0.0.0", "[::]", "[::1]"].includes(host) || /^\[::ffff:7f/.test(host));
}
// 套用修改後的檔案清單；雜湊即 copyManifestSha256。
export const applyFiles = (manifest, files) => manifest.map((f) => { const x = files.find((y) => y.path === f.path); return x ? { path: f.path, sha256: x.afterSha256, byteLength: x.afterByteLength } : f; });

const siteHost = (url) => new URL(url).host.replace(/^www\./, ""), folder = (path) => path.replace(/[^/]*$/, "");
export const sameSite = (a, b) => siteHost(a) === siteHost(b);
// 正式網址 → 修改版。專案網址對應入口頁，其餘依相對位置對應；找不到檔案就回 null，不猜。
// http／https 與有無 www. 視為同一網站。files 為副本內的路徑集合。
export function previewPage(url, { projectUrl, entryHtml, files }) {
  const u = new URL(url), p = new URL(projectUrl);
  if (!sameSite(url, projectUrl)) return null;
  let path = null;
  if (u.pathname === p.pathname) path = `/${entryHtml}`;
  else if (u.pathname.startsWith(folder(p.pathname))) path = folder(`/${entryHtml}`) + u.pathname.slice(folder(p.pathname).length);
  const decode = (x) => { try { return decodeURIComponent(x); } catch { return null; } };
  const file = path && [path, `${path}index.html`, `${path}/index.html`, `${path}.html`].map((x) => decode(x.slice(1))).find((x) => files.has(x) && /\.html?$/.test(x));
  return file ? { pagePath: file, url: PREVIEW_ORIGIN + path + u.search + u.hash } : null;
}
// 修改版位址 → 對應的正式網址，只用於核對 url_contains；證據仍保存真正開啟的位址。
export function siteUrl(url, target, projectUrl) {
  if (target.kind !== "revision" || new URL(url).origin !== target.previewOrigin) return url;
  const u = new URL(url), p = new URL(projectUrl), root = folder(`/${target.entryHtml}`);
  if (u.pathname === `/${target.entryHtml}`) return p.origin + p.pathname + u.search + u.hash;
  return p.origin + (u.pathname.startsWith(root) ? folder(p.pathname) + u.pathname.slice(root.length) : u.pathname) + u.search + u.hash;
}
// 執行器實際允許的來源。測修改版時拿掉正式網站，避免連回舊版而不自知。
export const effectiveOrigins = (origins, target, projectUrl) =>
  target.kind === "revision" ? [target.previewOrigin, ...origins.filter((o) => !sameSite(o, projectUrl))] : origins;

// 重測修改版前的檢查：由程式判斷，不使用 Claude。
export function revisionTestCheck(revision, baseRun, files) {
  const { project, personaSet, taskSpecification: spec } = baseRun.snapshot, seen = new Set(revision.pageComparisons.flatMap((c) => c.previewLimits));
  const tasks = spec.tasks.map((t) => {
    const s = t.startConditions, page = previewPage(s.startUrl, { projectUrl: project.url, entryHtml: revision.previewEntry, files });
    const hard = [!page && "start_page_missing", s.login === "logged_in" && "login_unavailable"].filter(Boolean);
    const soft = [s.requiredData.length > 0 && "test_data_unavailable", ...["external_request", "local_request_missing", "site_link"].filter((x) => seen.has(x))].filter(Boolean);
    return { taskId: t.taskId, name: t.name, startUrl: s.startUrl, startPagePath: page?.pagePath ?? null, status: hard.length ? "cannot_run" : soft.length ? "limited" : "ready", previewLimits: [...hard, ...soft] };
  });
  return { revisionId: revision.revisionId, revisionNumber: revision.revisionNumber, baseRunId: baseRun.runId, personaSetVersion: personaSet.version, taskSpecVersion: spec.version,
    canStart: tasks.every((t) => t.startPagePath) && tasks.some((t) => t.status !== "cannot_run"), tasks };
}
