// 讀取一輪測試的全部紀錄，並組成報告（RunExport）。只引用已保存的資料，不新增、不推測。
import { chartData } from "../../shared/derive.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import { ApiError } from "../errors.ts";
import { files, type Storage } from "../storage/index.ts";

export type RunRecord = { run: Run; attempts: TaskAttempt[]; actions: ActionEvent[]; evidence: Evidence[]; analysis: Analysis };

/** 還沒有結果的分析。 */
export const emptyAnalysis = ({ schemaVersion, runId }: Run, status: Exclude<Analysis["status"], "completed">, message: string | null = null): Analysis =>
  ({ schemaVersion, runId, status, message, promptVersion: null, modelId: null, generatedAt: null, issues: [], observations: [] });

/** 以 run.json 的 analysisStatus 為準：它最後才寫入，分析檔可能剛寫好、還沒生效。 */
function currentAnalysis(run: Run, saved: Analysis | null): Analysis {
  if (saved?.status === run.analysisStatus) return saved;
  const status = run.analysisStatus === "completed" ? "failed" : run.analysisStatus; // 標為完成卻沒有內容，不可顯示成「沒有問題」
  return emptyAnalysis(run, status, status === "not_started" && run.status === "stopped" ? "本輪由使用者停止，尚未進行分析。" : null);
}

/** 只接受已結束的測試；找不到回 not_found，還在執行回 run_not_finished。 */
export async function loadFinishedRun(storage: Storage, runId: string): Promise<RunRecord> {
  // 一次排入佇列，中間不會插進其他寫入，所以五份資料屬於同一時間點。
  const [run, attempts, actions, evidence, analysis] = await Promise.all([
    storage.read(files.run(runId)), storage.read(files.attempts(runId)), storage.readLog(files.actions(runId)), storage.readLog(files.evidence(runId)), storage.read(files.analysis(runId)),
  ]);
  if (!run) throw new ApiError("not_found");
  if (!["stopped", "completed", "failed"].includes(run.status)) throw new ApiError("run_not_finished");
  return { run, attempts: attempts ?? [], actions, evidence, analysis: currentAnalysis(run, analysis) };
}

export async function buildReport(storage: Storage, runId: string): Promise<RunExport> {
  const { run, attempts, actions, evidence, analysis } = await loadFinishedRun(storage, runId);
  const { personaSet, taskSpecification } = run.snapshot;
  const filter = { personaIds: personaSet.personas.map((p) => p.personaId), taskIds: taskSpecification.tasks.map((t) => t.taskId) };
  // 已結束的測試只會有契約允許的狀態與筆數；型別看不出來，由回應的契約驗證把關。
  const records = { run, attempts, actions, evidence, analysis } as unknown as Pick<RunExport, "run" | "attempts" | "actions" | "evidence" | "analysis">;
  return {
    format: "ux-agent-run", schemaVersion: run.schemaVersion, exportedAt: new Date().toISOString(),
    completeness: attempts.some((a) => a.scheduleStatus === "interrupted" || a.scheduleStatus === "not_run") ? "partial" : "full",
    disclaimer: "本報告為 AI 模擬測試結果，不代表真人的注意力、行為分布或完成任務所需時間。",
    ...records, chart: chartData({ attempts, actions, evidence }, filter),
    resources: evidence.map((e) => ({ path: e.resourcePath, sha256: e.sha256, byteLength: e.byteLength })),
  };
}
