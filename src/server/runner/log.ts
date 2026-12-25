// 一輪測試的紀錄：先寫入檔案，成功後才送出事件。T15 的排程與任務迴圈共用同一個，事件序號才會連續。
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import { storageRecorder, type Recorder } from "../browser/index.ts";
import { files, type Storage } from "../storage/index.ts";

type Progress = Extract<RunEvent, { type: "progress.updated" }>["data"];
export type Stage = Progress["stage"];
export type Current = { attemptId: string; actionCount: number; maxActions: number };

export type RunLog = {
  /** 所有任務目前已存檔的狀態，依執行順序。 */
  readonly attempts: readonly TaskAttempt[];
  /** 證據與操作：存檔後才送出 action.recorded。 */
  readonly recorder: Recorder;
  /** 存檔後送出 attempt.status_changed。 */
  saveAttempt(attempt: TaskAttempt): Promise<void>;
  progress(stage: Stage, current?: Current | null): Promise<void>;
  /** 其他事件（例如整輪狀態）；呼叫前必須先存好對應的檔案。 */
  emit<T extends RunEvent["type"]>(type: T, data: Extract<RunEvent, { type: T }>["data"]): Promise<void>;
};

/** onEvent 只在事件寫入檔案後呼叫，不可丟出錯誤。 */
export async function openRunLog(
  { storage, run, attempts: initial, onEvent }: { storage: Pick<Storage, "append" | "write" | "writePng" | "readLog">; run: Pick<Run, "runId" | "schemaVersion">; attempts: readonly TaskAttempt[]; onEvent: (event: RunEvent) => void },
): Promise<RunLog> {
  const { runId, schemaVersion } = run;
  let attempts = [...initial].sort((a, b) => a.order - b.order), eventSeq = (await storage.readLog(files.events(runId))).at(-1)?.eventSeq ?? 0;
  let last: Promise<unknown> = Promise.resolve();
  /** 依呼叫順序處理；失敗的那一筆不佔用序號，也不影響後面的寫入。 */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = last.then(work);
    last = result.catch(() => {});
    return result;
  }
  async function publish(type: RunEvent["type"], data: unknown): Promise<void> {
    const event = { schemaVersion, eventSeq: eventSeq + 1, runId, occurredAt: new Date().toISOString(), type, data } as RunEvent;
    await storage.append(files.events(runId), event);
    eventSeq = event.eventSeq;
    onEvent(event);
  }
  const base = storageRecorder(storage, runId);
  return {
    get attempts() { return attempts; },
    recorder: {
      evidence: (...args) => enqueue(() => base.evidence(...args)),
      action: (action) => {
        const saved = structuredClone(action);
        return enqueue(async () => {
          await base.action(saved);
          if (saved.status !== "in_progress") await publish("action.recorded", { action: saved });
        });
      },
    },
    saveAttempt: (attempt) => {
      const saved = structuredClone(attempt);
      return enqueue(async () => {
        if (!attempts.some((a) => a.attemptId === saved.attemptId)) throw new Error("這一輪沒有這個任務");
        const next = attempts.map((a) => (a.attemptId === saved.attemptId ? saved : a));
        await storage.write(files.attempts(runId), next);
        attempts = next;
        await publish("attempt.status_changed", { attempt: saved });
      });
    },
    progress: (stage, current = null) => enqueue(() => {
      const count = (status: TaskAttempt["scheduleStatus"]) => attempts.filter((a) => a.scheduleStatus === status).length;
      return publish("progress.updated", {
        stage, currentAttemptId: current?.attemptId ?? null, currentActionCount: current?.actionCount ?? null, currentMaxActions: current?.maxActions ?? null,
        counts: { pending: count("pending"), running: count("running"), finished: count("finished"), interrupted: count("interrupted"), not_run: count("not_run") },
      });
    }),
    emit: (type, data) => { const saved = structuredClone(data); return enqueue(() => publish(type, saved)); },
  };
}
