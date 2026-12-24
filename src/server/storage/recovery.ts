// 啟動復原（ADR-0003）：上次沒有正常結束的 Run 標為中斷，已有的操作與截圖全部保留，不推測結果。
import { deadEndCount, progressSteps, replayProgress } from "../../shared/derive.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import { files, type Storage } from "./index.ts";

export type RecoveryResult = { recovered: string[]; failed: { runId: string; error: Error }[] };

/** 必須在接受請求前執行。單一 Run 損壞不影響其他資料與啟動。 */
export async function recoverRuns(storage: Storage): Promise<RecoveryResult> {
  const result: RecoveryResult = { recovered: [], failed: [] };
  for (const runId of await storage.runIds()) {
    try { if (await recoverRun(storage, runId)) result.recovered.push(runId); }
    catch (error) { result.failed.push({ runId, error: error as Error }); }
  }
  return result;
}

async function recoverRun(storage: Storage, runId: string): Promise<boolean> {
  const run = await storage.read(files.run(runId));
  if (!run) return false;
  if (!["pending", "running", "stopping"].includes(run.status)) return run.analysisStatus === "running" && await failAnalysis(storage, run);

  const now = new Date().toISOString();
  const evidence = new Map<string | null, Evidence>((await storage.readLog(files.evidence(runId))).map((e) => [e.evidenceId, e]));
  const actions = await storage.readLog(files.actions(runId));
  let eventSeq = (await storage.readLog(files.events(runId))).at(-1)?.eventSeq ?? 0;
  // 事件也要補上：重新連線的畫面只會收到之後的事件，否則會一直顯示執行中。
  const emit = (type: RunEvent["type"], data: object) =>
    storage.append(files.events(runId), { schemaVersion: run.schemaVersion, eventSeq: ++eventSeq, runId, occurredAt: now, type, data } as RunEvent);
  const siblings = (a: Pick<ActionEvent, "attemptId" | "phase">) => actions.filter((x) => x.attemptId === a.attemptId && x.phase === a.phase).sort((x, y) => x.sequence - y.sequence);

  for (const [index, action] of actions.entries()) {
    if (action.status !== "in_progress") continue;
    const unknown = {
      ...action, status: "unknown", dispatched: true, settled: false, stateChanged: null, urlAfter: null, afterEvidenceId: null, endedAt: now,
      error: { code: "interrupted", message: "本工具在操作途中關閉，無法確認結果。" },
    } as ActionEvent;
    actions[index] = unknown;
    const list = siblings(unknown), at = list.indexOf(unknown);
    actions[index] = { ...unknown, ...replayProgress(progressSteps(list, evidence))[at] };
    await storage.append(files.actions(runId), actions[index]);
    await emit("action.recorded", { action: actions[index] });
  }

  const attempts = await storage.read(files.attempts(runId)) ?? [], changed: TaskAttempt[] = [];
  const recovered = attempts.map((attempt): TaskAttempt => {
    if (attempt.scheduleStatus !== "running" && attempt.scheduleStatus !== "pending") return attempt;
    const base = { ...attempt, scheduleReason: "app_interrupted", stopReason: null, outcome: null, outcomeReason: null, outcomeMessage: null, reviewReasons: [], judgmentStatus: "not_judged", judgment: null, endedAt: now } satisfies Partial<TaskAttempt>;
    // attempts.json 可能比操作紀錄舊，次數以已保存的操作為準。
    const task = siblings({ ...attempt, phase: "task" }), preparation = siblings({ ...attempt, phase: "preparation" });
    const next: TaskAttempt = attempt.scheduleStatus === "pending" && !task.length && !preparation.length
      ? { ...base, scheduleStatus: "not_run", endedAt: null }
      : {
        ...base, scheduleStatus: "interrupted", startedAt: attempt.startedAt ?? [...preparation, ...task][0]!.startedAt,
        actionCount: task.length, preparationActionCount: preparation.length, deadEndCount: deadEndCount(task, evidence),
        modelTurnCount: Math.max(attempt.modelTurnCount, ...task.map((a) => a.modelTurn)),
      };
    changed.push(next);
    return next;
  });
  if (changed.length) await storage.write(files.attempts(runId), recovered);
  for (const attempt of changed) await emit("attempt.status_changed", { attempt });

  const count = (status: TaskAttempt["scheduleStatus"]) => recovered.filter((a) => a.scheduleStatus === status).length;
  await emit("progress.updated", {
    stage: "ended", currentAttemptId: null, currentActionCount: null, currentMaxActions: null,
    counts: { pending: 0, running: 0, finished: count("finished"), interrupted: count("interrupted"), not_run: count("not_run") },
  });
  const end = { status: "failed", stopReason: "app_interrupted", error: { code: "app_interrupted", message: "本工具在測試途中關閉。" } } as const;
  await emit("run.status_changed", end);
  // 最後才改 run.json：復原途中再次中斷時，下次啟動會重做。
  await storage.write(files.run(runId), { ...run, ...end, endedAt: now });
  return true;
}

/** 測試已結束、問題整理到一半：只把分析標為失敗，之後可重試；測試結果不變。 */
async function failAnalysis(storage: Storage, run: Run): Promise<true> {
  const { runId, schemaVersion } = run, status = "failed", message = "本工具在整理問題途中關閉，請再試一次。";
  const analysis = await storage.read(files.analysis(runId));
  await storage.write(files.analysis(runId), {
    ...(analysis ?? { schemaVersion, runId, promptVersion: null, modelId: null }), status, message, generatedAt: null, issues: [], observations: [],
  });
  const eventSeq = ((await storage.readLog(files.events(runId))).at(-1)?.eventSeq ?? 0) + 1;
  await storage.append(files.events(runId), { schemaVersion, eventSeq, runId, occurredAt: new Date().toISOString(), type: "analysis.status_changed", data: { status, message } });
  await storage.write(files.run(runId), { ...run, analysisStatus: status });
  return true;
}
