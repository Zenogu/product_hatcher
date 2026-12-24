// 把契約的 RunExport 整理成畫面要用的索引；不改變、不補造任何資料。
import { chartData, screenGroupLabel } from "../shared/chart-data.ts";
import type { ActionEvent } from "../shared/generated/action-event.schema.d.ts";
import type { Issue } from "../shared/generated/analysis.schema.d.ts";
import type { ChartData } from "../shared/generated/chart.schema.d.ts";
import type { Evidence } from "../shared/generated/evidence.schema.d.ts";
import type { RunExport } from "../shared/generated/run-export.schema.d.ts";
import type { TaskAttempt } from "../shared/generated/task-attempt.schema.d.ts";
import { reasonLabel, type Result } from "./labels.ts";

export type Filter = ChartData["filter"];
export type NumberedIssue = Issue & { number: number };

const RANK = { blocker: 0, major: 1, minor: 2 };
/** 依等級排序，同級維持契約順序；編號在清單與圖表一致。 */
export const numberIssues = (issues: Issue[]): NumberedIssue[] =>
  [...issues].sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((issue, i) => ({ ...issue, number: i + 1 }));

export const resultOf = (a: TaskAttempt): Result => a.outcome ?? (a.scheduleStatus === "interrupted" ? "interrupted" : "not_run");

/** 至少一項任務有「完成」或「未完成」的結果，才有可以分析的紀錄。 */
export const canAnalyze = (data: RunExport): boolean =>
  (data.attempts as unknown as TaskAttempt[]).some((a) => a.outcome === "completed" || a.outcome === "not_completed");

export function reasonOf(a: TaskAttempt): string {
  const reason = a.scheduleReason;
  if (a.scheduleStatus === "interrupted") return reason === "user_stopped" ? "你停止測試時正在進行，不算成功或失敗" : `${reasonLabel(reason ?? "")}；當時正在進行，不算成功或失敗`;
  if (a.scheduleStatus === "not_run") return reason === "user_stopped" ? "停止前還沒開始" : `${reasonLabel(reason ?? "")}；這一項還沒開始`;
  return reasonLabel(a.outcomeReason ?? "");
}

export type InvalidRow = { result: Result; reason: string; message: string | null; attempts: TaskAttempt[] };
const INVALID: Result[] = ["blocked_precondition", "execution_error", "interrupted", "not_run"];
/** 條件不足、執行錯誤、中斷、未執行：同狀態、同原因、同說明的合成一列。 */
export function invalidRows(attempts: TaskAttempt[]): InvalidRow[] {
  const rows = new Map<string, InvalidRow>();
  for (const a of attempts) {
    const result = resultOf(a);
    if (!INVALID.includes(result)) continue;
    const reason = reasonOf(a), message = a.outcomeMessage === reason ? null : a.outcomeMessage, key = JSON.stringify([result, reason, message]);
    const row = rows.get(key);
    if (row) row.attempts.push(a); else rows.set(key, { result, reason, message, attempts: [a] });
  }
  return [...rows.values()].sort((a, b) => INVALID.indexOf(a.result) - INVALID.indexOf(b.result));
}

export function indexReport(data: RunExport) {
  // 產生的型別把這兩個陣列的內容簡化掉了，實際格式由契約保證。
  const attempts = data.attempts as unknown as TaskAttempt[], actions = data.actions as unknown as ActionEvent[], evidence: Evidence[] = data.evidence;
  const { personaSet: { personas }, taskSpecification: { tasks } } = data.run.snapshot;
  const attemptById = new Map(attempts.map((a) => [a.attemptId, a])), actionById = new Map(actions.map((a) => [a.actionId, a]));
  const evidenceById = new Map(evidence.map((e) => [e.evidenceId, e]));
  const personaName = new Map(personas.map((p) => [p.personaId, p.name])), taskName = new Map(tasks.map((t) => [t.taskId, t.name]));
  const issues = data.analysis.status === "completed" ? numberIssues(data.analysis.issues) : [];
  const chart = (filter: Filter) => chartData({ attempts, actions, evidence }, filter);
  const everything: Filter = { personaIds: personas.map((p) => p.personaId), taskIds: tasks.map((t) => t.taskId) };

  // 名稱以完整資料計算，篩選時才不會變動；同名的加序號。
  const groupName = new Map<string, string>(), used = new Map<string, number>();
  for (const g of chart(everything).groups) {
    const label = screenGroupLabel(g), n = (used.get(label) ?? 0) + 1;
    used.set(label, n);
    groupName.set(g.screenGroupId, n > 1 ? `${label}（${n}）` : label);
  }

  /** 問題編號的位置：屬於這個問題的操作中第一個有點擊座標的；都沒有才看重現步驟，因為重現步驟的開頭常是正常的前置操作。 */
  const anchorOf = (issue: Issue) => [...issue.relatedActionIds, ...issue.reproductionSteps.map((s) => s.actionId)].map((id) => actionById.get(id)?.click).find((c) => c) ?? null;
  const attemptsOf = (ids: string[]) => ids.flatMap((id) => attemptById.get(id) ?? []);
  const attemptName = (a: { personaId: string; taskId: string }) => `${personaName.get(a.personaId)}・${taskName.get(a.taskId)}`;
  const actionsOf = (attemptId: string, phase: ActionEvent["phase"]) =>
    actions.filter((a) => a.attemptId === attemptId && a.phase === phase).sort((a, b) => a.sequence - b.sequence);

  return { data, attempts, personas, tasks, attemptById, actionById, evidenceById, personaName, taskName, issues, chart, everything, groupName, anchorOf, attemptsOf, attemptName, actionsOf };
}
export type ReportIndex = ReturnType<typeof indexReport>;
