// 一輪測試從建立到結束：六位人設依序執行、停止、失敗與存檔（docs/architecture/runtime-rules.md）。
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { deadEndCount, hashJson, runSummary } from "../../shared/derive.ts";
import type { CreateRunRequest, RunList, RunView } from "../../shared/generated/api.schema.d.ts";
import type { ExecutionErrorReason } from "../../shared/generated/common.schema.d.ts";
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import type { AnalysisService } from "../analysis/index.ts";
import { createTaskBrowser, type TaskBrowser } from "../browser/index.ts";
import { ApiError } from "../errors.ts";
import type { Model } from "../model/index.ts";
import type { Prep } from "../prep/index.ts";
import type { Revisions } from "../revision/index.ts";
import { openRunLog, pendingAttempt, runAttempt, type RunLog } from "../runner/index.ts";
import type { Secrets } from "../secrets/index.ts";
import { files, StorageDataError, type Storage } from "../storage/index.ts";
import { createFeed } from "./feed.ts";
import { setUp, type Setup } from "./setup.ts";

export type RunsOptions = {
  port: number; storage: Storage; secrets: Secrets; model: Model; prep: Prep; revisions: Revisions; analysis: AnalysisService;
  /** 供日誌使用；可能含網址，不可顯示給使用者。 */
  onError?: (error: unknown, runId: string) => void;
};
export type Runs = ReturnType<typeof createRuns>;
type Progress = RunView["progress"];
type RunError = NonNullable<Run["error"]>;
/** 記憶體中的這一輪；每個欄位都在檔案寫好之後才更新，所以畫面不會先看到還沒存好的狀態。 */
type Active = {
  run: Run; log: RunLog; progress: Progress | null; lastEventSeq: number; preview: Setup["preview"];
  stop: AbortController; stopRequestedAt: string | null;
  /** 按下停止後，「停止中」寫入檔案的工作；不會丟出錯誤。 */
  stopping: Promise<void> | null;
  /** run.json 的修改依序執行。 */
  changes: Promise<unknown>;
  /** 結果已經決定，再按停止也不會改變。 */
  ending: boolean;
  /** 最後狀態寫不進檔案時才有值；重新整理時會再試著寫入。 */
  unsaved: { run: Run; attempts: TaskAttempt[] } | null;
  done: Promise<void>;
};

const SCHEMA_VERSION = "1.2.0", ENDED = ["stopped", "completed", "failed"], SAVE_RETRY_MS = [200, 1000];
const labels = new Map((JSON.parse(readFileSync(new URL("../../../contracts/catalog/reason-codes.v1.json", import.meta.url), "utf8")) as { reasons: { code: string; label: string }[] }).reasons.map((r) => [r.code, r.label]));
const failure = (code: RunError["code"], message = labels.get(code) ?? code): RunError => ({ code, message });
const now = () => new Date().toISOString();
const newest = <T extends { createdAt: string }>(items: T[]) => items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const isStorageError = (error: unknown) => error instanceof StorageDataError || (error instanceof ApiError && error.code === "storage_failed");

export function progressOf(attempts: readonly TaskAttempt[], last: Omit<Progress, "counts"> | null): Progress {
  const count = (status: TaskAttempt["scheduleStatus"]) => attempts.filter((a) => a.scheduleStatus === status).length;
  const { stage, currentAttemptId, currentActionCount, currentMaxActions } = last ?? { stage: "waiting" as const, currentAttemptId: null, currentActionCount: null, currentMaxActions: null };
  return { stage, currentAttemptId, currentActionCount, currentMaxActions, counts: { pending: count("pending"), running: count("running"), finished: count("finished"), interrupted: count("interrupted"), not_run: count("not_run") } };
}
const AT_END = { stage: "ended", currentAttemptId: null, currentActionCount: null, currentMaxActions: null } as const;

export function createRuns({ port, storage, secrets, model, prep, revisions, analysis, onError = () => {} }: RunsOptions) {
  const feed = createFeed((runId) => storage.readLog(files.events(runId))), streams = new Map<() => void, string>(), closing = new AbortController();
  /** 還在記憶體中的測試：進行中的那一輪，以及最後狀態還沒存進檔案的。 */
  const live = new Map<string, Active>();
  const current = () => [...live.values()].find((a) => !a.unsaved) ?? null;
  analysis.events.on("event", feed.publish); // 分析的事件由分析模組寫入檔案

  // ---- 讀取 ----
  const viewOf = (run: Run, attempts: readonly TaskAttempt[], progress: Progress, lastEventSeq: number) => ({ run, attempts, progress, lastEventSeq }) as unknown as RunView; // 筆數由回應的契約驗證把關
  function liveView({ run, log, progress, lastEventSeq, unsaved }: Active): RunView {
    return unsaved ? viewOf(unsaved.run, unsaved.attempts, progressOf(unsaved.attempts, AT_END), lastEventSeq) : viewOf(run, log.attempts, progressOf(log.attempts, progress), lastEventSeq);
  }
  async function getRun(runId: string): Promise<RunView> {
    const active = live.get(runId);
    if (active?.unsaved) await save(active).catch((error: unknown) => onError(error, runId)); // 磁碟恢復後補存
    if (active && live.has(runId)) return liveView(active);
    // 一次排入佇列，三份資料屬於同一時間點。
    const [run, attempts, events] = await Promise.all([storage.read(files.run(runId)), storage.read(files.attempts(runId)), storage.readLog(files.events(runId))]);
    if (!run) throw new ApiError("not_found");
    const last = ENDED.includes(run.status) ? AT_END : events.findLast((e) => e.type === "progress.updated")?.data ?? null;
    return viewOf(run, attempts ?? [], progressOf(attempts ?? [], last), events.at(-1)?.eventSeq ?? 0);
  }
  async function listRuns(projectId: string): Promise<RunList> {
    await prep.getProject(projectId);
    const items: RunList["items"] = [];
    for (const runId of await storage.runIds()) {
      try {
        const active = live.get(runId);
        const [run, attempts, saved] = active ? [active.unsaved?.run ?? active.run, active.unsaved?.attempts ?? active.log.attempts, null]
          : await Promise.all([storage.read(files.run(runId)), storage.read(files.attempts(runId)), storage.read(files.analysis(runId))]);
        if (run?.projectId !== projectId) continue;
        // 以 run.json 為準；分析檔可能剛寫好、還沒生效。
        const done = saved?.status === "completed" && run.analysisStatus === "completed";
        items.push(runSummary({ run, attempts: [...attempts ?? []], analysis: done ? saved : { status: "not_started", issues: [] } }));
      } catch (error) {
        if (error instanceof ApiError) throw error;
        onError(error, runId); // 單一測試的檔案損壞，不影響其他測試
      }
    }
    return { items: newest(items) };
  }

  // ---- 建立 ----
  let creating: Promise<unknown> = Promise.resolve();
  function createRun(request: CreateRunRequest): Promise<RunView> {
    const made = creating.then(() => prepareRun(request));
    creating = made.catch(() => {});
    return made;
  }
  async function prepareRun(request: CreateRunRequest): Promise<RunView> {
    if (closing.signal.aborted) throw new ApiError("internal_error");
    // 畫面可能已經看到結束，但最後的事件還在寫；等它寫完，不誤報還有測試在執行。
    const ending = current();
    if (ending?.ending) await ending.done;
    if (current()) throw new ApiError("run_already_active");
    const { snapshot, comparison, preview } = await setUp({ storage, secrets, model, prep, revisions }, request), runId = `run_${randomUUID()}`;
    const run: Run = {
      schemaVersion: SCHEMA_VERSION, runId, projectId: request.projectId, status: "pending", stopReason: null, error: null, analysisStatus: "not_started", snapshot, snapshotSha256: hashJson(snapshot), comparison,
      createdAt: now(), startedAt: null, stopRequestedAt: null, endedAt: null,
    };
    const { personaSet: { personas }, taskSpecification: { tasks } } = snapshot;
    const attempts = personas.flatMap((p, i) => tasks.map((t, j) => pendingAttempt(runId, p.personaId, t.taskId, i * tasks.length + j + 1, preview.get(t.taskId)?.limits)));
    // run.json 最後寫：沒有它的資料夾不算一輪測試，中途失敗時不會留下半套紀錄。
    await storage.write(files.attempts(runId), attempts);
    const log = await openRunLog({ storage, run, attempts, onEvent: (event) => received(active, event) });
    const active: Active = {
      run, log, progress: null, lastEventSeq: 0, preview, stop: new AbortController(), stopRequestedAt: null, stopping: null, changes: Promise.resolve(), ending: false, unsaved: null, done: Promise.resolve(),
    };
    await storage.write(files.run(runId), run);
    live.set(runId, active);
    const view = liveView(active);
    active.done = execute(active);
    return view;
  }
  function received(active: Active, event: RunEvent): void {
    active.lastEventSeq = event.eventSeq;
    if (event.type === "progress.updated") active.progress = event.data;
    feed.publish(event);
  }

  // ---- 執行 ----
  /** 存好 run.json 才更新記憶體並送出事件。輪到這一筆時才決定怎麼改；回傳 null 就不改。 */
  function changeRun(active: Active, change: (run: Run) => Partial<Run> | null): Promise<void> {
    const work = active.changes.then(async () => {
      const patch = change(active.run);
      if (!patch) return;
      const next = { ...active.run, ...patch } as Run;
      await storage.write(files.run(next.runId), next);
      active.run = next;
      await active.log.emit("run.status_changed", { status: next.status, stopReason: next.stopReason, error: next.error });
    });
    active.changes = work.catch(() => {});
    return work;
  }

  /** 任務迴圈用的紀錄。停止時，先記下「停止中」再記任務中斷；產品關閉時不再改狀態，由下次啟動的復原標為中斷。 */
  function runnerLog(active: Active): RunLog {
    const { log } = active, gate = async (work: () => Promise<void>) => {
      await active.stopping;
      if (!closing.signal.aborted) await work();
    };
    return {
      get attempts() { return log.attempts; }, recorder: log.recorder, emit: log.emit,
      saveAttempt: (attempt) => gate(() => log.saveAttempt(attempt)), progress: (...args) => gate(() => log.progress(...args)),
    };
  }

  async function execute(active: Active): Promise<void> {
    let error: RunError | null;
    const last: { attempt?: TaskAttempt } = {};
    try { error = await runAll(active, last); }
    catch (cause) {
      onError(cause, active.run.runId);
      error = isStorageError(cause) ? failure("storage_failed") : failure("browser_tool_failed", "發生未預期的錯誤，這一輪已中止。");
    }
    if (closing.signal.aborted) return;
    active.ending = true; // 從這裡開始不再接受停止，結果不會中途改變
    await finish(active, error, last.attempt).catch((cause: unknown) => onError(cause, active.run.runId));
  }

  /** 人設 1 的全部任務 → 人設 2 ……。回傳整輪失敗的原因；正常跑完或被停止時是 null。 */
  async function runAll(active: Active, last: { attempt?: TaskAttempt }): Promise<RunError | null> {
    const { run: { runId, snapshot }, stop, preview } = active, { limits, target, taskSpecification: { tasks } } = snapshot, log = runnerLog(active);
    await changeRun(active, () => (stop.signal.aborted ? null : { status: "running", startedAt: now() }));
    if (stop.signal.aborted) return null;
    if (target.kind === "revision") {
      // 紀錄寫好後再開一次：這時別的修改已不能開始，確定測的就是這一版。
      try { await revisions.openPreview(target.revisionId); } catch (error) { onError(error, runId); return failure("site_unreachable", "修改版的本機預覽無法開啟，這一輪沒有開始測試。"); }
    }

    let browser: TaskBrowser | null = null, personaId: string | null = null, errors = 0;
    const closeBrowser = async () => {
      const old = browser;
      browser = null;
      try { await old?.close(); } catch (error) { onError(error, runId); }
    };
    try {
      for (const { attemptId, taskId, personaId: next } of [...log.attempts]) {
        if (stop.signal.aborted) return null;
        if (next !== personaId) { await closeBrowser(); personaId = next; } // 人設之間不共用登入、cookie 與頁面
        if (stop.signal.aborted) return null;
        const fresh = tasks.find((t) => t.taskId === taskId)!.startConditions.session === "fresh", startUrl = preview.get(taskId)?.startUrl;
        const { attempt, endsRun, error } = await runAttempt({
          run: active.run, attemptId, log, model, secrets, stop: stop.signal, ...(startUrl && { startUrl }),
          browser: async () => {
            if (fresh) await closeBrowser();
            return browser ??= await createTaskBrowser({ limits, signal: closing.signal, blockedPorts: [port], ...(target.kind === "revision" && { previewPort: 4312 as const }) });
          },
        });
        last.attempt = attempt;
        if (error) onError(error, runId);
        if (stop.signal.aborted) return null;
        if (endsRun) return failure(endsRun);
        if (attempt.stopReason === "browser_crashed" || attempt.stopReason === "browser_tool_failed") await closeBrowser();
        errors = attempt.outcome === "execution_error" ? errors + 1 : 0;
        if (errors >= limits.maxConsecutiveExecutionErrors) {
          const code = attempt.outcomeReason as ExecutionErrorReason;
          return failure(code, `連續 ${errors} 個任務發生執行錯誤，所以中止這一輪。最後一個是：${labels.get(code) ?? code}。`);
        }
      }
      return null;
    } finally { await closeBrowser(); }
  }

  // ---- 結束 ----
  /** 決定每個任務與整輪的最後狀態，然後存檔。已有結果的任務一律不變。 */
  async function finish(active: Active, error: RunError | null, last: TaskAttempt | undefined): Promise<void> {
    const { log } = active, { runId } = active.run, stopped = active.stop.signal.aborted, scheduleReason = stopped ? "user_stopped" : "run_failed";
    await active.stopping;
    const attempts = await Promise.all(log.attempts.map(async (saved): Promise<TaskAttempt> => {
      const attempt = saved.attemptId === last?.attemptId ? last : saved; // 最後一個結果可能剛才沒存成功
      if (attempt.scheduleStatus === "running") return { ...attempt, ...await recordedCounts(attempt), scheduleStatus: "interrupted", scheduleReason, endedAt: now() };
      return attempt.scheduleStatus === "pending" || attempt.scheduleStatus === "not_run" ? { ...attempt, scheduleStatus: "not_run", scheduleReason, previewLimits: [] } : attempt;
    }));
    const status = stopped ? "stopped" : error ? "failed" : "completed";
    const run = { ...active.run, status, stopReason: status === "completed" ? null : scheduleReason, error: status === "failed" ? error : null, stopRequestedAt: active.stopRequestedAt, endedAt: now() } as Run;
    const final = { run, attempts };
    for (const wait of [...SAVE_RETRY_MS, null]) {
      try { return await persist(active, final); } catch (cause) {
        onError(cause, runId);
        if (wait === null || closing.signal.aborted) break;
        await sleep(wait);
      }
    }
    active.unsaved = final;
    for (const [end, id] of streams) if (id === runId) end(); // 事件也寫不進去，讓畫面重新讀取
  }
  /** 只有程式出錯、任務迴圈沒有回報結果時才會用到；次數以已保存的操作為準。 */
  async function recordedCounts({ attemptId, runId }: TaskAttempt): Promise<Partial<TaskAttempt>> {
    try {
      const [actions, evidence] = await Promise.all([storage.readLog(files.actions(runId)), storage.readLog(files.evidence(runId))]), own = actions.filter((a) => a.attemptId === attemptId), task = own.filter((a) => a.phase === "task");
      return { actionCount: task.length, preparationActionCount: own.length - task.length, modelTurnCount: Math.max(0, ...task.map((a) => a.modelTurn)), deadEndCount: deadEndCount(task, new Map(evidence.map((e) => [e.evidenceId, e]))) };
    } catch (error) { onError(error, runId); return {}; }
  }
  async function persist(active: Active, { run, attempts }: { run: Run; attempts: TaskAttempt[] }): Promise<void> {
    const { log } = active, { runId } = run;
    for (const attempt of attempts) if (hashJson(log.attempts.find((a) => a.attemptId === attempt.attemptId)) !== hashJson(attempt)) await log.saveAttempt(attempt);
    await log.progress("ended");
    await changeRun(active, () => run);
    live.delete(runId);
    // 停止或失敗的測試不會呼叫模型，由分析模組判斷；之後這一輪的事件只由它寫入。
    analysis.analyzeAfterRun(runId).catch((error: unknown) => onError(error, runId));
  }
  const saving = new Map<Active, Promise<void>>();
  /** 補存最後狀態；同時有好幾個請求時只存一次。 */
  function save(active: Active): Promise<void> {
    let work = saving.get(active);
    if (!work) saving.set(active, work = persist(active, active.unsaved!).finally(() => saving.delete(active)));
    return work;
  }

  // ---- 停止 ----
  async function stopRun(runId: string): Promise<RunView> {
    const active = live.get(runId);
    if (!active) {
      if (!await storage.read(files.run(runId))) throw new ApiError("not_found");
      throw new ApiError("run_not_active");
    }
    if (active.ending && !active.stopping) await active.done;
    if (active.unsaved || (active.ending && !active.stopping)) throw new ApiError("run_not_active");
    if (!active.stopping) {
      // 時間與停止訊號在同一刻，之後不會再有新的任務或操作開始。
      const stopRequestedAt = active.stopRequestedAt = now();
      active.stop.abort();
      active.stopping = changeRun(active, ({ status }) => (status === "running" ? { status: "stopping", stopRequestedAt } : null)).catch((error: unknown) => {
        onError(error, runId); // 沒存成功仍然照樣停止，最後狀態會再試著寫入
        if (active.run.status === "running") active.run = { ...active.run, status: "stopping", stopRequestedAt } as Run;
      });
    }
    await active.stopping;
    if (active.run.status === "pending") await active.done; // 還沒開始就停止：沒有「停止中」，直接等到已停止
    return liveView(active);
  }

  return {
    createRun, getRun, listRuns, stopRun,
    /**
     * 補送 after 之後的事件並持續接收，直到呼叫回傳的函式。
     * 測試結束後連線保留，以便接收分析狀態。onEnd：之後不會再有事件，請關閉連線。
     */
    async follow(runId: string, after: number, deliver: (event: RunEvent) => void, onEnd: () => void): Promise<() => void> {
      const active = live.get(runId);
      if (!active && !await storage.read(files.run(runId))) throw new ApiError("not_found");
      if (active?.unsaved || closing.signal.aborted) throw new ApiError("internal_error"); // 事件不完整，讓畫面改用 GET
      streams.set(onEnd, runId);
      try {
        const cancel = await feed.follow(runId, after, deliver);
        return () => { streams.delete(onEnd); cancel(); };
      } catch (error) { streams.delete(onEnd); throw error; }
    },
    /** 停下進行中的測試並關閉瀏覽器，不改寫狀態；下次啟動時由復原標為中斷。要在關閉儲存之前呼叫。 */
    async close(): Promise<void> {
      closing.abort();
      const halt = async () => { for (const active of live.values()) active.stop.abort(); await Promise.all([...live.values()].map((active) => active.done)); };
      await halt();
      await creating;
      await halt();
      await Promise.allSettled(saving.values());
      analysis.events.off("event", feed.publish);
      for (const end of streams.keys()) end();
    },
  };
}
