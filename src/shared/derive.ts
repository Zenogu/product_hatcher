// 移植自 contracts/scripts/derive.mjs，結果必須相同（tests/unit/shared/derive.test.ts 逐一比對）。
// 這個檔案使用 node:crypto，只供後端使用；前端請用 chart-data.ts 或後端回傳的雜湊。
import { createHash } from "node:crypto";
import type { ActionEvent } from "./generated/action-event.schema.d.ts";
import type { Analysis } from "./generated/analysis.schema.d.ts";
import type { RevisionTestCheck, RunSummary } from "./generated/api.schema.d.ts";
import type { ChangePlan, FileEntry, Revision } from "./generated/change.schema.d.ts";
import type { BlockedReason, ExecutionErrorReason, Limits, Outcome, PreviewLimit, ProgressResult, ReviewReason, ScheduleStatus, StopReason, TestTarget } from "./generated/common.schema.d.ts";
import type { Evidence } from "./generated/evidence.schema.d.ts";
import type { Persona, PersonaSet } from "./generated/persona-set.schema.d.ts";
import type { Run } from "./generated/run.schema.d.ts";
import type { TaskAttempt } from "./generated/task-attempt.schema.d.ts";
import type { TaskSpecification } from "./generated/task-specification.schema.d.ts";

export { chartData, projectDisplayName, screenGroupLabel, toDisplay, toImage, toPage } from "./chart-data.ts";

type EvidenceById = ReadonlyMap<string | null, Pick<Evidence, "progressSha256" | "sha256">>;
type Strategy = Persona["strategy"];
type Judgment = NonNullable<TaskAttempt["judgment"]>;

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

// 物件鍵依 UTF-16 碼元遞增排序、無空白；陣列保留順序。
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map((k) => `${JSON.stringify(k)}:${canonical(object[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
export const hashJson = (value: unknown): string => sha256(canonical(value));

// 三個確認點各自雜湊的內容。
export const personaSetContentHash = (s: Pick<PersonaSet, "projectVersion" | "personas">): string => hashJson({ projectVersion: s.projectVersion, personas: s.personas });
export const taskSpecContentHash = (s: Pick<TaskSpecification, "projectVersion" | "personaSetId" | "personaSetVersion" | "tasks" | "reviewItems">): string =>
  hashJson({ projectVersion: s.projectVersion, personaSetId: s.personaSetId, personaSetVersion: s.personaSetVersion, tasks: s.tasks, reviewItems: s.reviewItems });
export const planContentHash = (p: Pick<ChangePlan, "analysisSha256" | "baseRevisionId" | "baseManifestSha256" | "adjustment" | "items" | "notPlanned">): string =>
  hashJson({ analysisSha256: p.analysisSha256, baseRevisionId: p.baseRevisionId, baseManifestSha256: p.baseManifestSha256, adjustment: p.adjustment, items: p.items, notPlanned: p.notPlanned });
export const analysisHash = (a: Pick<Analysis, "issues" | "observations">): string => hashJson({ issues: a.issues, observations: a.observations });

// 畫面分組：完全相同的鍵才同組，沒有「差不多就算同組」。
export const stateKeyHash = (e: Pick<Evidence, "state" | "viewport" | "scroll">): string =>
  hashJson({ pageKey: e.state.pageKey, openLayers: e.state.openLayers, layoutSha256: e.state.layoutSha256, viewport: e.viewport, scroll: e.scroll });
export const screenGroupId = (stateKeySha256: string): string => `sgr_${stateKeySha256.slice(0, 16)}`;

const cell = (n: number) => Math.floor(n / 16);
// 同一動作：種類、頁面、目標（以頁面座標定位）與參數都相同。
// 點擊落在可辨識的元素上就以元素為目標（不論用編號或座標指定）；辨識不到元素才用 16×16 px 格子。
// 捲動不比較距離；輸入文字先統一 Unicode（NFC）並去除前後空白。press_key 的 target 是當時的焦點元素。
export function sameActionKey(action: Pick<ActionEvent, "kind" | "target" | "params">, before: Pick<Evidence, "state" | "scroll">): string {
  const { targeting, requestedPoint, amountPx, ...params } = action.params;
  if (typeof params.text === "string") params.text = params.text.normalize("NFC").trim();
  let target = null;
  if (targeting === "point" && !action.target) {
    const point = requestedPoint as { x: number; y: number };
    target = { cellX: cell(point.x + before.scroll.x), cellY: cell(point.y + before.scroll.y) };
  } else if (action.target) {
    const { role, label, box } = action.target;
    target = { role, label, at: box && [Math.round(box.x + before.scroll.x), Math.round(box.y + before.scroll.y), Math.round(box.width), Math.round(box.height)] };
  }
  return hashJson({ kind: action.kind, pageKey: before.state.pageKey, target, params });
}

export type ProgressStep = { key: string; before: string | undefined; after: string | null; failed?: boolean; ambiguous?: boolean };
// 進展與連續無進展次數。steps 為同一 attempt、同一 phase 依序的操作；
// before／after 是 progressSha256，after 為 null 表示未穩定或取不到。
export function replayProgress(steps: ProgressStep[]): { progressResult: ProgressResult; noProgressStreak: number }[] {
  let last: string | null = null, seen = new Set<string>(), streak = 0;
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
export const progressSteps = (actions: ActionEvent[], evidenceById: EvidenceById): ProgressStep[] => actions.map((a) => {
  const before = evidenceById.get(a.beforeEvidenceId), after = a.settled ? evidenceById.get(a.afterEvidenceId) : null;
  return {
    key: a.sameActionKey, before: before?.progressSha256, after: a.status === "unknown" ? null : after?.progressSha256 ?? null, failed: ["failed", "rejected"].includes(a.status),
    ambiguous: !!after && ["click", "hover"].includes(a.kind) && !a.target && before?.progressSha256 === after.progressSha256 && before?.sha256 !== after.sha256,
  };
});

// 有進展、但回到本任務先前看過的狀態（捲動除外），視為走錯後返回。
export function returnedActionIds(actions: ActionEvent[], evidenceById: EvidenceById): Set<string> {
  const seen = new Set<string>(), out = new Set<string>();
  for (const a of actions) {
    const before = evidenceById.get(a.beforeEvidenceId)?.progressSha256, after = a.settled ? evidenceById.get(a.afterEvidenceId)?.progressSha256 : null;
    if (before) seen.add(before);
    if (after && a.kind !== "scroll" && a.progressResult === "progress" && seen.has(after)) out.add(a.actionId);
    if (after) seen.add(after);
  }
  return out;
}
// 走不通次數 = 沒有進展的不同動作數 ＋ 走錯後返回的次數。
export const deadEndCount = (actions: ActionEvent[], evidenceById: EvidenceById): number =>
  new Set(actions.filter((a) => a.progressResult === "no_progress").map((a) => a.sameActionKey)).size + returnedActionIds(actions, evidenceById).size;
// 首次過早回報做不到會被退回；之後沒有新操作又再次回報，就接受並標示 early_give_up。
export const acceptGiveUp = ({ deadEndCount, giveUpAfter, rejectedSinceLastAction }: { deadEndCount: number; giveUpAfter: number; rejectedSinceLastAction: boolean }): boolean =>
  deadEndCount >= giveUpAfter || rejectedSinceLastAction;

export const maxModelTurns = (task: { maxActions: number }, limits: Pick<Limits, "modelTurnsPerAction" | "extraModelTurns">): number =>
  task.maxActions * limits.modelTurnsPerAction + limits.extraModelTurns;

// 問題等級中可由程式計算的部分。門檻為候選值，T12 校準後固定。
export const FRICTION = { majorExtraActions: 3, majorNoProgressStreak: 2 };
type Friction = { extraActions: number; maxNoProgressStreak: number };
export function frictionLevel({ extraActions, maxNoProgressStreak }: Friction): "major" | "minor" | null {
  if (extraActions >= FRICTION.majorExtraActions || maxNoProgressStreak >= FRICTION.majorNoProgressStreak) return "major";
  return extraActions >= 1 ? "minor" : null;
}
// related：同一個 attempt 內歸因於某問題的操作；all：該 attempt 的全部操作。
export function friction(related: ActionEvent[], all: ActionEvent[], evidenceById: EvidenceById): Friction {
  const back = returnedActionIds(all, evidenceById);
  return { extraActions: related.filter((a) => a.progressResult === "no_progress" || back.has(a.actionId)).length, maxNoProgressStreak: Math.max(0, ...related.map((a) => a.noProgressStreak)) };
}

// contracts/catalog/persona-strategy.v1.json 的格式。
export type StrategyCatalog = {
  minDifferentFieldsPerPair: number;
  minValuesPerField: number;
  fields: { field: keyof Strategy; options: { value: string | number | boolean; ruleText: string }[] }[];
};
// 六位 Persona 的策略差異。回傳問題清單，空陣列代表通過。
export function diversityProblems(strategies: Strategy[], catalog: StrategyCatalog): string[] {
  const names = catalog.fields.map((f) => f.field), out: string[] = [];
  if (strategies.length !== 6) out.push("必須剛好六位");
  strategies.forEach((s, i) => catalog.fields.forEach((f) => { if (!f.options.some((o) => o.value === s[f.field])) out.push(`第 ${i + 1} 位的 ${f.field} 不是固定選項`); }));
  strategies.forEach((a, i) => strategies.slice(i + 1).forEach((b, j) => {
    if (names.filter((n) => a[n] !== b[n]).length < catalog.minDifferentFieldsPerPair) out.push(`第 ${i + 1} 與第 ${i + j + 2} 位的策略差異不足`);
  }));
  for (const n of names) if (new Set(strategies.map((s) => s[n])).size < catalog.minValuesPerField) out.push(`${n} 六位都相同`);
  return out;
}
export const strategyRuleTexts = (strategy: Strategy, catalog: StrategyCatalog): string[] => catalog.fields.map((f) => {
  const option = f.options.find((o) => o.value === strategy[f.field]);
  if (!option) throw new Error(`${f.field} 不是固定選項`);
  return option.ruleText.replace("{n}", String(strategy[f.field]));
});

export type OutcomeInput = {
  scheduleStatus?: ScheduleStatus;
  stopReason: StopReason | null;
  judgmentStatus: TaskAttempt["judgmentStatus"];
  judgment: Pick<Judgment, "criteria" | "blockedReason"> | null;
  judgmentError?: ExecutionErrorReason | null;
};
export type OutcomeReasons = { blocked: BlockedReason[]; error: ExecutionErrorReason[] };
// 任務結果的唯一順序：完成 → 執行錯誤 → 條件不足 → 未完成。回傳 null 表示還不能決定。
// reasons 取自 common.schema.json 的列舉。
export function deriveOutcome({ scheduleStatus = "finished", stopReason, judgmentStatus, judgment, judgmentError = null }: OutcomeInput, reasons: OutcomeReasons): { outcome: Outcome | null; outcomeReason: string | null } | null {
  if (scheduleStatus !== "finished") return { outcome: null, outcomeReason: null };
  const judged = judgmentStatus === "judged" ? judgment : null;
  const verdicts = judged ? judged.criteria.map((c) => c.verdict) : [];
  const includes = (list: string[]) => stopReason !== null && list.includes(stopReason);
  if (verdicts.length && verdicts.every((v) => v === "met")) return { outcome: "completed", outcomeReason: "success_criteria_met" };
  if (includes(reasons.error)) return { outcome: "execution_error", outcomeReason: stopReason };
  if (judgmentStatus === "failed") return { outcome: "execution_error", outcomeReason: judgmentError };
  if (includes(reasons.blocked)) return { outcome: "blocked_precondition", outcomeReason: stopReason };
  if (!judged) return null;
  if (judged.blockedReason) return { outcome: "blocked_precondition", outcomeReason: judged.blockedReason };
  if (stopReason === "persona_claimed_completed") return { outcome: "not_completed", outcomeReason: verdicts.includes("not_met") ? "success_not_met" : "success_unverified" };
  return { outcome: "not_completed", outcomeReason: stopReason === "persona_reported_blocked" ? "blocked_claim_unverified" : stopReason };
}
// 需要人工複查的原因。citation_check_failed 只能由複核步驟寫入，這裡不計算。
// 修改版的預覽缺少正式網站的功能時，未完成不能直接歸咎於介面。
export function deriveReviewReasons(
  { outcome, stopReason, judgment, deadEndCount, previewLimits = [] }: { outcome: Outcome | null; stopReason: StopReason | null; judgment: Pick<Judgment, "criteria"> | null; deadEndCount: number; previewLimits?: PreviewLimit[] },
  giveUpAfter: number,
): ReviewReason[] {
  if (outcome !== "not_completed") return [];
  if (!judgment) throw new Error("未完成的任務必須有判定");
  const reasons: (ReviewReason | false)[] = [
    judgment.criteria.some((c) => c.verdict === "uncertain") && "criterion_uncertain",
    stopReason === "persona_gave_up" && deadEndCount < giveUpAfter && "early_give_up",
    stopReason === "model_turn_limit_reached" && "model_turn_limit",
    stopReason === "persona_reported_blocked" && "blocked_claim_unverified",
    previewLimits.length > 0 && "preview_limited",
  ];
  return reasons.filter((r) => r !== false);
}
// 交給判定模型的停止原因：隱藏 Persona 的主張。
export const judgeStopReason = (stopReason: StopReason): string => (stopReason.startsWith("persona_") ? "persona_ended" : stopReason);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
export const quoteFound = (quote: string, evidence: Pick<Evidence, "visibleText">[]): boolean => evidence.some((e) => squash(e.visibleText).includes(squash(quote)));

// 歷次測試清單的一列，全部由 Run、TaskAttempt、Analysis 計算，不另存。
export function runSummary({ run, attempts, analysis }: { run: Run; attempts: TaskAttempt[]; analysis: Pick<Analysis, "status" | "issues"> }): RunSummary {
  const count = (test: (a: TaskAttempt) => boolean) => attempts.filter(test).length;
  const counts = {
    completed: count((a) => a.outcome === "completed"), not_completed: count((a) => a.outcome === "not_completed"),
    blocked_precondition: count((a) => a.outcome === "blocked_precondition"), execution_error: count((a) => a.outcome === "execution_error"),
    interrupted: count((a) => a.scheduleStatus === "interrupted"), not_run: count((a) => a.scheduleStatus === "not_run"), pending: count((a) => ["pending", "running"].includes(a.scheduleStatus)),
  };
  return {
    runId: run.runId, projectId: run.projectId, status: run.status, analysisStatus: run.analysisStatus, createdAt: run.createdAt, endedAt: run.endedAt, target: run.snapshot.target, baseRunId: run.comparison?.baseRunId ?? null,
    completeness: !["stopped", "completed", "failed"].includes(run.status) ? null : counts.interrupted + counts.not_run ? "partial" : "full",
    counts, needsReviewCount: count((a) => a.reviewReasons.length > 0), issueCount: analysis.status === "completed" ? analysis.issues.length : null,
  };
}

// ---- 修改副本與預覽 ----
export const PREVIEW_ORIGIN = "http://127.0.0.1:4312";
// 本產品自己的位址（4310～4312）。使用者輸入的網址、任務起始頁與允許網站都不可指向這裡。
// 只看字面；其他主機名稱解析到本機時，由執行器在連線時擋下。
export function isProductAddress(url: string): boolean {
  const { hostname, port } = new URL(url), host = hostname.replace(/\.$/, "");
  return ["4310", "4311", "4312"].includes(port) && (host === "localhost" || host.endsWith(".localhost") || /^127\./.test(host) || ["0.0.0.0", "[::]", "[::1]"].includes(host) || /^\[::ffff:7f/.test(host));
}
// 套用修改後的檔案清單；雜湊即 copyManifestSha256。
export const applyFiles = (manifest: FileEntry[], files: Pick<Revision["files"][number], "path" | "afterSha256" | "afterByteLength">[]): FileEntry[] =>
  manifest.map((f) => { const x = files.find((y) => y.path === f.path); return x ? { path: f.path, sha256: x.afterSha256, byteLength: x.afterByteLength } : f; });

const siteHost = (url: string) => new URL(url).host.replace(/^www\./, ""), folder = (path: string) => path.replace(/[^/]*$/, "");
export const sameSite = (a: string, b: string): boolean => siteHost(a) === siteHost(b);
// 正式網址 → 修改版。專案網址對應入口頁，其餘依相對位置對應；找不到檔案就回 null，不猜。
// http／https 與有無 www. 視為同一網站。files 為副本內的路徑集合。
export function previewPage(url: string, { projectUrl, entryHtml, files }: { projectUrl: string; entryHtml: string; files: ReadonlySet<string> }): { pagePath: string; url: string } | null {
  const u = new URL(url), p = new URL(projectUrl);
  if (!sameSite(url, projectUrl)) return null;
  let path: string | null = null;
  if (u.pathname === p.pathname) path = `/${entryHtml}`;
  else if (u.pathname.startsWith(folder(p.pathname))) path = folder(`/${entryHtml}`) + u.pathname.slice(folder(p.pathname).length);
  if (!path) return null;
  const decode = (x: string) => { try { return decodeURIComponent(x); } catch { return null; } };
  const file = [path, `${path}index.html`, `${path}/index.html`, `${path}.html`].map((x) => decode(x.slice(1))).find((x) => x !== null && files.has(x) && /\.html?$/.test(x));
  return file ? { pagePath: file, url: PREVIEW_ORIGIN + path + u.search + u.hash } : null;
}
// 修改版位址 → 對應的正式網址，只用於核對 url_contains；證據仍保存真正開啟的位址。
export function siteUrl(url: string, target: TestTarget, projectUrl: string): string {
  if (target.kind !== "revision" || new URL(url).origin !== target.previewOrigin) return url;
  const u = new URL(url), p = new URL(projectUrl), root = folder(`/${target.entryHtml}`);
  if (u.pathname === `/${target.entryHtml}`) return p.origin + p.pathname + u.search + u.hash;
  return p.origin + (u.pathname.startsWith(root) ? folder(p.pathname) + u.pathname.slice(root.length) : u.pathname) + u.search + u.hash;
}
// 執行器實際允許的來源。測修改版時拿掉正式網站，避免連回舊版而不自知。
export const effectiveOrigins = (origins: string[], target: TestTarget, projectUrl: string): string[] =>
  target.kind === "revision" ? [target.previewOrigin, ...origins.filter((o) => !sameSite(o, projectUrl))] : origins;

// 重測修改版前的檢查：由程式判斷，不使用 Claude。
export function revisionTestCheck(revision: Revision, baseRun: Run, files: ReadonlySet<string>): RevisionTestCheck {
  const { project, personaSet, taskSpecification: spec } = baseRun.snapshot;
  const seen = new Set<PreviewLimit>(revision.pageComparisons.flatMap((c) => c.previewLimits));
  const tasks = spec.tasks.map((t) => {
    const s = t.startConditions, page = previewPage(s.startUrl, { projectUrl: project.url, entryHtml: revision.previewEntry, files });
    const hard: PreviewLimit[] = [], soft: PreviewLimit[] = [];
    if (!page) hard.push("start_page_missing");
    if (s.login === "logged_in") hard.push("login_unavailable");
    if (s.requiredData.length > 0) soft.push("test_data_unavailable");
    soft.push(...(["external_request", "local_request_missing", "site_link"] as const).filter((x) => seen.has(x)));
    const status: "cannot_run" | "limited" | "ready" = hard.length ? "cannot_run" : soft.length ? "limited" : "ready";
    return { taskId: t.taskId, name: t.name, startUrl: s.startUrl, startPagePath: page?.pagePath ?? null, status, previewLimits: [...hard, ...soft] };
  });
  return {
    revisionId: revision.revisionId, revisionNumber: revision.revisionNumber, baseRunId: baseRun.runId, personaSetVersion: personaSet.version, taskSpecVersion: spec.version,
    canStart: tasks.every((t) => t.startPagePath) && tasks.some((t) => t.status !== "cannot_run"),
    tasks: tasks as RevisionTestCheck["tasks"], // 契約保證 3～5 個任務，map 之後型別看不出來
  };
}
