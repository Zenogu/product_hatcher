// 執行畫面的契約測試資料與假的進度連線：以契約範例為底，每一筆都通過格式驗證。
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { RunSummary, RunView } from "../../../src/shared/generated/api.schema.d.ts";
import type { ActionEvent, RunEvent, RunProgress } from "../../../src/shared/generated/run-event.schema.d.ts";
import type { TaskAttempt } from "../../../src/shared/generated/task-attempt.schema.d.ts";
import { checked } from "./contract.ts";
import { personas, PROJECT_ID, RUNS, TASKS } from "./prep-data.ts";

const example = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/examples/valid/${path}`, import.meta.url), "utf8"));
export const RUN_ID = "run_live";
const FULL = example("run_full/run.json"), STOPPED = example("run_stopped/run.json");
const BLANK: TaskAttempt = STOPPED.attempts.at(-1), CUT: TaskAttempt = STOPPED.attempts[4];
const own = <T extends object>(value: T) => ({ ...value, runId: RUN_ID });

type Run = RunView["run"];
type Options = {
  status?: Run["status"]; /** 前幾項已有結果 */ finished?: number; now?: "running" | "interrupted" | "error" | null;
  run?: Partial<Run>; progress?: Partial<RunProgress>; seq?: number; review?: boolean; /** 任務數 */ tasks?: 3 | 5;
};
const OVER = ["stopped", "failed", "completed"];

/** 前 finished 項用契約範例的結果，下一項依 now，其餘等待中；已結束的一輪則是未執行。 */
export function runView({ status = "running", finished = 7, now = "running", run = {}, progress = {}, seq = 10, review = false, tasks = 3 }: Options = {}): RunView {
  const over = OVER.includes(status), reason = run.stopReason ?? "user_stopped", snapshot = FULL.run.snapshot;
  const list = tasks === 3 ? TASKS : [...TASKS, ...[4, 5].map((n) => ({ ...TASKS[2]!, taskId: `tsk_0${n}`, name: `確認第 ${n} 種活動的報名方式與費用` }))];
  const people = personas({ status: "confirmed" }).personaSet;
  const attempts = people.personas.flatMap((p) => list.map((t) => ({ personaId: p.personaId, taskId: t.taskId }))).map((ids, i): TaskAttempt => {
    const at = { ...ids, runId: RUN_ID, order: i + 1, attemptId: `att_live-${String(i + 1).padStart(2, "0")}` }, done: TaskAttempt = FULL.attempts[i % 18];
    if (i < finished) return { ...done, ...at, ...(review && done.outcome === "not_completed" && { reviewReasons: ["early_give_up"] as TaskAttempt["reviewReasons"] }) };
    if (i === finished && now === "running") return { ...BLANK, ...at, scheduleStatus: "running", scheduleReason: null, startedAt: "2026-12-24T03:00:30Z" };
    if (i === finished && now === "interrupted") return { ...CUT, ...at, scheduleReason: reason as TaskAttempt["scheduleReason"] };
    if (i === finished && now === "error") return { ...(FULL.attempts[15] as TaskAttempt), ...at };
    return { ...BLANK, ...at, scheduleStatus: over ? "not_run" : "pending", scheduleReason: over ? (reason as TaskAttempt["scheduleReason"]) : null };
  });
  const count = (s: TaskAttempt["scheduleStatus"]) => attempts.filter((a) => a.scheduleStatus === s).length;
  const current = attempts.find((a) => a.scheduleStatus === "running");
  return checked("api.schema.json#/$defs/runView", {
    run: {
      ...own(FULL.run), projectId: PROJECT_ID, status, comparison: null, analysisStatus: "not_started", stopReason: status === "stopped" ? "user_stopped" : null, error: null,
      startedAt: status === "pending" ? null : "2026-12-24T03:00:04Z", stopRequestedAt: null, endedAt: over ? "2026-12-24T03:18:00Z" : null,
      snapshot: { ...snapshot, personaSet: people, taskSpecification: { ...snapshot.taskSpecification, tasks: list } }, ...run,
    },
    attempts,
    progress: {
      stage: over ? "ended" : current ? "executing_task" : "waiting", currentAttemptId: current?.attemptId ?? null, currentActionCount: current ? 0 : null, currentMaxActions: current ? 30 : null,
      counts: { pending: count("pending"), running: count("running"), finished: count("finished"), interrupted: count("interrupted"), not_run: count("not_run") }, ...progress,
    },
    lastEventSeq: seq,
  });
}

/** 清單那一列要和 runView 是同一輪。 */
export const summary = (status: RunSummary["status"], change: Partial<RunSummary> = {}): RunSummary => checked("api.schema.json#/$defs/runSummary", {
  ...RUNS[0]!, runId: RUN_ID, projectId: PROJECT_ID, status, analysisStatus: "not_started", issueCount: null, completeness: OVER.includes(status) ? (status === "completed" ? "full" : "partial") : null, endedAt: OVER.includes(status) ? "2026-12-24T03:18:00Z" : null, ...change,
});

const SAMPLE: ActionEvent = STOPPED.actions[0];
export const action = (sequence: number, change: Partial<ActionEvent> = {}): ActionEvent => checked("action-event.schema.json", {
  ...own(SAMPLE), actionId: `act_live-${sequence}`, attemptId: "att_live-08", personaId: "per_03", taskId: "tsk_02", sequence, beforeEvidenceId: `evd_live-${sequence}`, afterEvidenceId: `evd_live-${sequence + 1}`, ...change,
});
export const scroll = (sequence: number) => action(sequence, { ...(STOPPED.actions.find((a: ActionEvent) => a.kind === "scroll") as ActionEvent), actionId: `act_live-${sequence}`, attemptId: "att_live-08", runId: RUN_ID, sequence, afterEvidenceId: `evd_live-${sequence + 1}`, beforeEvidenceId: `evd_live-${sequence}` });

type Of<T extends RunEvent["type"]> = { type: T; data: unknown };
export type Sent = Of<RunEvent["type"]>;

/** 換掉瀏覽器的 EventSource，由測試決定何時送事件、斷線與恢復。真正的連線在 run-events.spec.ts 與 run-flow.spec.ts。 */
export async function fakeEvents(page: Page) {
  await page.addInitScript(() => {
    class FakeSource extends EventTarget {
      static CLOSED = 2; static OPEN = 1; static CONNECTING = 0;
      readyState = 1; onopen: (() => void) | null = null; onerror: (() => void) | null = null;
      readonly url: string;
      constructor(url: string) { super(); this.url = url; Object.assign(window, { uxtSource: this }); setTimeout(() => this.onopen?.()); }
      close() { this.readyState = 2; }
    }
    Object.assign(window, { EventSource: FakeSource });
  });
  type Source = EventTarget & { readyState: number; url: string; onopen: (() => void) | null; onerror: (() => void) | null };
  const ready = () => page.waitForFunction(() => { const s = (window as unknown as { uxtSource?: Source }).uxtSource; return s && s.readyState !== 2 && s.onopen; });
  let seq = 0;
  return {
    /** 接下來的事件從 after 的下一筆開始編號。 */
    from(after: number) { seq = after; },
    async send(...events: Sent[]) {
      await ready();
      const list = events.map(({ type, data }) => checked<RunEvent>("run-event.schema.json", { schemaVersion: "1.2.0", eventSeq: ++seq, runId: RUN_ID, occurredAt: "2026-12-24T03:05:00Z", type, data }));
      await page.evaluate((items) => { for (const e of items) (window as unknown as { uxtSource: Source }).uxtSource.dispatchEvent(new MessageEvent(e.type, { data: JSON.stringify(e) })); }, list as { type: string }[]);
    },
    async drop() { await ready(); await page.evaluate(() => { const s = (window as unknown as { uxtSource: Source }).uxtSource; s.readyState = 0; s.onerror?.(); }); },
    async restore() { await page.evaluate(() => { const s = (window as unknown as { uxtSource: Source }).uxtSource; s.readyState = 1; s.onopen?.(); }); },
  };
}
export const statusEvent = (status: Run["status"], stopReason: Run["stopReason"] = null, error: Run["error"] = null): Sent => ({ type: "run.status_changed", data: { status, stopReason, error } });
export const analysisEvent = (status: Run["analysisStatus"], message: string | null = null): Sent => ({ type: "analysis.status_changed", data: { status, message } });
/** 從一個狀態換到另一個狀態時，後端會送出的任務與進度事件。 */
export const changes = (before: RunView, after: RunView): Sent[] => [
  ...after.attempts.filter((a, i) => JSON.stringify(a) !== JSON.stringify(before.attempts[i])).map((attempt): Sent => ({ type: "attempt.status_changed", data: { attempt } })),
  { type: "progress.updated", data: after.progress },
];
