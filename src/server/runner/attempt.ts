// 一位 Persona × 一項任務：起始條件 → 登入準備 → 觀察、決定、執行 → 判定。
// 所有限制都由這裡強制執行，不透露給模型；計數與結果的算法一律來自 src/shared/derive.ts。
import { randomUUID } from "node:crypto";
import { acceptGiveUp, deadEndCount, deriveOutcome, deriveReviewReasons, effectiveOrigins, maxModelTurns } from "../../shared/derive.ts";
import type { ExecutionErrorReason, StopReason } from "../../shared/generated/common.schema.d.ts";
import type { ToolResult } from "../../shared/generated/observation.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import { BrowserError, type TaskBrowser, type TaskSession } from "../browser/index.ts";
import { ApiError } from "../errors.ts";
import { ModelError, type Model } from "../model/index.ts";
import type { Secrets } from "../secrets/index.ts";
import { StorageDataError } from "../storage/index.ts";
import { endsRun, isBlocked, labelOf, REASONS } from "./catalog.ts";
import { judge, type Judged } from "./judge.ts";
import type { RunLog, Stage } from "./log.ts";
import { showsLogout, signIn } from "./sign-in.ts";
import { createTalk, readDecision } from "./talk.ts";
import { createTrail } from "./trail.ts";

export type AttemptOptions = {
  /** 只使用不會改變的快照。 */
  run: Pick<Run, "runId" | "snapshot">;
  /** log.attempts 中一筆 pending 的任務，決定是哪位 Persona 的哪項任務。 */
  attemptId: string;
  log: RunLog;
  /** 需要時才呼叫。session 為 fresh 的任務要給全新的瀏覽器，continue 則給前一任務用過的那一個；由呼叫端關閉。 */
  browser: () => Promise<TaskBrowser>;
  model: Pick<Model, "send" | "prompts" | "modelId">;
  secrets: Pick<Secrets, "login" | "redactor">;
  /** 使用者按下停止。不要用同一個訊號關閉瀏覽器，否則已送出的操作拿不到結果。 */
  stop: AbortSignal;
  /** 測修改版時，傳入換算後的預覽位址；不填就用任務的起始頁。 */
  startUrl?: string;
};
export type AttemptResult = {
  attempt: TaskAttempt;
  /** 不是 null 時，整輪要以這個原因結束（金鑰、額度或磁碟）。 */
  endsRun: ExecutionErrorReason | null;
  /** 造成停止的原始錯誤，只供本機日誌；可能含網址，不可顯示或匯出。 */
  error: unknown;
};

/** 因規則或錯誤停下。 */
class Halt extends Error {
  readonly reason: StopReason;
  constructor(reason: StopReason) { super(reason); this.name = "Halt"; this.reason = reason; }
}
/** 使用者按了停止。 */
class Stopped extends Error {}

const CLAIMS = { completed: "persona_claimed_completed", gave_up: "persona_gave_up", blocked: "persona_reported_blocked" } as const;
const REMIND = "你已經好幾次只看畫面而沒有操作。請選擇一個操作；如果已經完成、做不到或缺少條件，請用 finish_task 回報。";
const LOOK_FIRST = "你還沒看過畫面，所以這次沒有執行。這是目前的畫面，請依畫面再決定。";
const NOT_YET = "還可以依操作規則嘗試其他方法，請繼續。";
const now = () => new Date().toISOString();
/** 每個瀏覽器目前登入的測試帳號；有紀錄代表已經執行過任務。 */
const used = new WeakMap<TaskBrowser, { login: string | null }>();

function reasonOf(error: unknown): StopReason {
  if (error instanceof Halt) return error.reason;
  if (error instanceof ModelError) return error.reason === "cancelled" ? "model_unavailable" : error.reason;
  if (error instanceof StorageDataError || (error instanceof ApiError && error.code === "storage_failed")) return "storage_failed";
  return error instanceof BrowserError && error.code === "browser_crashed" ? "browser_crashed" : "browser_tool_failed";
}

/** 尚未執行的任務；建立一輪測試時，每位 Persona × 每項任務各一筆。 */
export const pendingAttempt = (runId: string, personaId: string, taskId: string, order: number, previewLimits: TaskAttempt["previewLimits"] = []): TaskAttempt => ({
  schemaVersion: "1.2.0", attemptId: `att_${randomUUID()}`, runId, personaId, taskId, order, scheduleStatus: "pending", scheduleReason: null, stopReason: null, outcome: null, outcomeReason: null, outcomeMessage: null,
  reviewReasons: [], previewLimits, startConditionCheck: { status: "not_checked", message: null, unverified: [], evidenceIds: [] }, personaReport: null, judgmentStatus: "not_judged", judgment: null,
  deadEndCount: 0, actionCount: 0, preparationActionCount: 0, modelTurnCount: 0, modelRetryCount: 0, startedAt: null, endedAt: null,
});

/** 執行到有結果或被停止為止。執行中的錯誤都寫進結果，不會丟出；只有呼叫方式不正確時才丟出。 */
export async function runAttempt({ run, attemptId, log, browser: openBrowser, model, secrets, stop, startUrl }: AttemptOptions): Promise<AttemptResult> {
  const { runId, snapshot } = run, { limits, target, project } = snapshot, pending = log.attempts.find((a) => a.attemptId === attemptId);
  const persona = snapshot.personaSet.personas.find((p) => p.personaId === pending?.personaId), task = snapshot.taskSpecification.tasks.find((t) => t.taskId === pending?.taskId);
  if (!pending || !persona || !task || pending.scheduleStatus !== "pending") throw new Error("這個任務不存在或已經執行過");
  for (const id of ["action-decision", "outcome-judgment"] as const) if (model.prompts.get(id)?.sha256 !== snapshot.model.steps[id].promptSha256) throw new Error(`${id} 的提示與這一輪記錄的版本不同`);
  if (model.modelId !== snapshot.model.modelId) throw new Error("模型與這一輪記錄的不同");

  const draft: TaskAttempt = structuredClone(pending), trail = createTrail(log.recorder), conditions = task.startConditions;
  const credentialRef = target.kind === "revision" ? null : conditions.credentialRef; // 不在預覽填入帳號密碼
  const late = new AbortController();
  let current: TaskSession | null = null;
  let redact: (text: string) => string = String, timer: NodeJS.Timeout | undefined, started = false, error: unknown = null;
  const checkpoint = (): void => {
    if (stop.aborted) throw new Stopped();
    if (late.signal.aborted) throw new Halt("attempt_timeout");
  };
  const progress = (stage: Stage) => log.progress(stop.aborted ? "stopping" : stage, { attemptId, actionCount: trail.actions("task").length, maxActions: task.maxActions });

  /** 存下最終狀態。存不進去時仍回傳結果，並要求結束整輪。 */
  async function finish(last: TaskAttempt, reasons: (string | null)[]): Promise<AttemptResult> {
    let fatal = reasons.find((r) => r !== null && endsRun(r)) ?? null;
    try { await log.saveAttempt(last); } catch (e) { error = e; fatal = "storage_failed"; }
    return { attempt: last, endsRun: fatal as ExecutionErrorReason | null, error };
  }
  const counts = () => ({ actionCount: trail.actions("task").length, preparationActionCount: trail.actions("preparation").length, deadEndCount: deadEndCount(trail.actions("task"), trail.evidenceById) });
  const interrupted = () => finish({ ...draft, ...counts(), scheduleStatus: "interrupted", scheduleReason: "user_stopped", personaReport: null, endedAt: now() }, []);

  // ---- 起始條件 ----
  const ids = (phase: "preparation" | "task") => trail.evidence(phase).slice(-1).map((e) => e.evidenceId);
  function unmet(reason: StopReason, message: string): Halt {
    const evidenceIds = [...ids("preparation"), ...ids("task")] as TaskAttempt["startConditionCheck"]["evidenceIds"];
    draft.startConditionCheck = { ...draft.startConditionCheck, status: isBlocked(reason) ? "not_met" : "not_checked", message, evidenceIds };
    return new Halt(reason);
  }
  async function prepare(): Promise<TaskSession> {
    draft.startConditionCheck.unverified = conditions.requiredData;
    const done = (id: string) => log.attempts.some((a) => a.personaId === persona!.personaId && a.taskId === id && a.outcome === "completed");
    if (!conditions.prerequisiteTaskIds.every(done)) throw unmet("prerequisite_task_not_completed", "前面的必要任務沒有完成。");
    const signedIn = conditions.login === "logged_in";
    if (signedIn && target.kind === "revision") throw unmet("login_required", "修改版的本機預覽不能登入，但這個任務需要登入。");
    const credential = credentialRef ? { credentialRef, login: () => secrets.login(credentialRef) } : null;
    if (signedIn && !(await credential?.login())) throw unmet("login_required", "這個任務需要登入，但沒有可用的測試帳號。");
    redact = await secrets.redactor();
    checkpoint();

    const browser = await openBrowser();
    let state = used.get(browser);
    if (conditions.session === "fresh" && state) throw new Error("session 為 fresh 的任務必須使用新的瀏覽器");
    if (conditions.session === "continue" && !state) throw unmet("start_state_not_reached", "這個任務要沿用前一個任務的畫面與登入狀態，但前一個瀏覽器已經關閉。");
    used.set(browser, state ??= { login: null });
    const begin = (phase: "preparation" | "task") => {
      checkpoint();
      return browser.start({
        runId, personaId: draft.personaId, taskId: draft.taskId, attemptId, startUrl: startUrl ?? conditions.startUrl, origins: effectiveOrigins(task!.allowedScope.origins, target, project.url), siteUrl: project.url,
        stopBoundaries: task!.stopBoundaries, credential, redact, recorder: trail.recorder(phase),
      });
    };
    let session: TaskSession | null = null;
    const needsLogin = signedIn && state.login !== credentialRef;
    if (!needsLogin) session = current = await begin("task");
    if (needsLogin || (signedIn && session?.started.stopReason === "login_required")) {
      const entry = await begin("preparation"), { stopReason, access } = entry.started;
      if (stopReason && stopReason !== "login_required") throw unmet(stopReason, access.message);
      const result = await signIn(entry, { maxActions: limits.maxPreparationActions, checkpoint, signal: stop });
      checkpoint();
      if (!result.ok) throw "stopped" in result ? unmet(result.stopped, labelOf(result.stopped)) : unmet(result.reason, result.message);
      state.login = credentialRef;
      session = current = await begin("task");
      if (session.started.stopReason === "login_required") throw unmet("start_state_not_reached", "登入之後，起始頁仍然要求登入。");
    }
    const { access, evidence, observation, stopReason } = session!.started;
    const expectedLogin = stopReason === "login_required" && conditions.login === "logged_out"; // 起始頁就是登入畫面，正是任務要的狀態
    if (stopReason && !expectedLogin) throw unmet(stopReason, access.message);
    if (!evidence || !observation) throw unmet("browser_tool_failed", "起始頁已開啟，但無法取得畫面。");
    if (conditions.login === "logged_out" && (state.login || showsLogout(observation))) throw unmet("start_state_not_reached", "這個任務要從未登入的狀態開始，但目前已經登入。");
    draft.startConditionCheck = { ...draft.startConditionCheck, status: "met", message: "起始頁已開啟。", evidenceIds: [...ids("preparation"), evidence.evidenceId] as TaskAttempt["startConditionCheck"]["evidenceIds"] };
    return session!;
  }

  // ---- 觀察 → 決定 → 執行 ----
  async function loop(session: TaskSession): Promise<StopReason> {
    const talk = createTalk({ prompt: model.prompts.get("action-decision")!, step: snapshot.model.steps["action-decision"], persona: persona!, task: task!, credentialRef, redact });
    const signal = AbortSignal.any([stop, late.signal]), turnLimit = maxModelTurns(task!, limits);
    let seen = false, idle = 0, invalid = 0, rejectedSinceLastAction = false;
    for (;;) {
      checkpoint();
      if (draft.modelTurnCount >= turnLimit) return "model_turn_limit_reached";
      let content = null;
      try {
        const { message, retryCount } = await model.send(talk.request(), { signal, timeoutMs: limits.modelRequestTimeoutMs, maxRetries: limits.maxModelRetries });
        draft.modelRetryCount += retryCount;
        draft.modelTurnCount++;
        content = message.content;
      } catch (e) {
        if (!(e instanceof ModelError)) throw e;
        draft.modelRetryCount += e.retryCount;
        checkpoint();
        if (e.status === 200 || e.reason === "model_output_invalid") draft.modelTurnCount++; // 有回覆才算一個回合
        if (e.reason !== "model_output_invalid") throw e;
      }
      checkpoint();
      const decision = content && readDecision(content, credentialRef);
      if (!content || !decision) {
        if (++invalid >= limits.maxInvalidModelOutputs) return "model_output_invalid";
        continue; // 丟棄，不寫入歷史，原樣重送
      }
      invalid = 0;

      let result: ToolResult, screenshot: Buffer | null = null;
      if (!seen) {
        // 模型先要求觀察才看得到第一個畫面；網頁內容因此只會出現在工具結果中。
        const looked = decision.kind === "look", { observation } = session.started;
        seen = true;
        idle++;
        screenshot = session.started.screenshot;
        result = { ok: looked, actionStatus: null, errorCode: null, message: looked ? "這是目前的畫面。" : LOOK_FIRST, visibleChange: null, observation };
      } else if (decision.kind === "act") {
        const { action, stopReason, ...after } = await session.act(decision.call, { modelTurn: draft.modelTurnCount, signal: stop });
        idle = 0;
        rejectedSinceLastAction = false;
        await progress("executing_task");
        if (stopReason) return stopReason;
        if (action.error?.code === "interrupted") { checkpoint(); return "browser_tool_failed"; }
        if (action.noProgressStreak >= task!.noProgressLimit) return "no_progress_limit_reached";
        if (trail.actions("task").length >= task!.maxActions) return "action_limit_reached";
        ({ toolResult: result, screenshot } = after);
      } else if (decision.kind === "look") {
        const { stopReason, ...after } = await session.waitAndObserve();
        if (stopReason) return stopReason;
        idle++;
        ({ toolResult: result, screenshot } = after);
      } else {
        const { claim, explanation } = decision;
        if (claim !== "gave_up" || acceptGiveUp({ deadEndCount: counts().deadEndCount, giveUpAfter: persona!.strategy.giveUpAfter, rejectedSinceLastAction })) {
          draft.personaReport = { claim, explanation: redact(explanation).slice(0, 4000) };
          return CLAIMS[claim];
        }
        rejectedSinceLastAction = true;
        idle++;
        result = { ok: false, actionStatus: null, errorCode: "give_up_not_accepted", message: NOT_YET, visibleChange: null, observation: null };
      }
      if (idle >= limits.maxConsecutiveIdleTurns) return "idle_turn_limit_reached";
      if (idle === limits.idleReminderAfterTurns) result = { ...result, message: `${result.message}${REMIND}` };
      talk.add(content, result, screenshot);
    }
  }

  // ---- 流程 ----
  if (stop.aborted) return finish({ ...draft, scheduleStatus: "not_run", scheduleReason: "user_stopped" }, []);
  let stopReason: StopReason;
  draft.startedAt = now();
  draft.scheduleStatus = "running";
  try {
    timer = setTimeout(() => late.abort(), limits.attemptTimeoutMs);
    await log.saveAttempt(draft);
    await progress("checking_start_conditions");
    const session = await prepare();
    started = true;
    await progress("executing_task");
    stopReason = await loop(session);
  } catch (e) {
    stopReason = reasonOf(e);
    if (!(e instanceof Halt || e instanceof Stopped)) error = e;
  } finally { clearTimeout(timer); }
  await trail.settle();
  // 開始前已知的限制，加上執行中實際遇到的。
  if (target.kind === "revision") draft.previewLimits = [...new Set([...draft.previewLimits, ...((current as TaskSession | null)?.previewLimits() ?? [])])];
  if (stop.aborted) return interrupted(); // 即使已有完整成功畫面，也不評價成敗

  let judged: Judged = { judgmentStatus: "not_judged", judgment: null, judgmentError: null, citationFailed: false, retryCount: 0, error: null };
  if (started) {
    if (stopReason !== "storage_failed") try { await progress("judging_result"); } catch (e) { stopReason = "storage_failed"; error = e; }
    judged = await judge({ snapshot, task, startCheck: draft.startConditionCheck, stopReason, actions: trail.actions("task"), evidence: trail.evidence("task"), screenshots: trail.screenshots(), model, redact, signal: stop });
    error ??= judged.error;
  }
  if (stop.aborted) return interrupted();

  const { judgmentStatus, judgment, judgmentError, citationFailed } = judged, derived = deriveOutcome({ stopReason, judgmentStatus, judgment, judgmentError }, REASONS);
  if (!derived?.outcome || !derived.outcomeReason) throw new Error("無法決定任務結果");
  const { outcome, outcomeReason } = derived, { deadEndCount: deadEnds } = counts();
  const reviewReasons = deriveReviewReasons({ outcome, stopReason, judgment, deadEndCount: deadEnds, previewLimits: draft.previewLimits }, persona.strategy.giveUpAfter);
  return finish({
    ...draft, ...counts(), scheduleStatus: "finished", stopReason, outcome, outcomeReason, judgmentStatus, judgment, modelRetryCount: draft.modelRetryCount + judged.retryCount, endedAt: now(),
    personaReport: stopReason.startsWith("persona_") ? draft.personaReport : null,
    outcomeMessage: (draft.startConditionCheck.status === "met" ? null : draft.startConditionCheck.message) ?? labelOf(outcomeReason),
    reviewReasons: [...reviewReasons, ...(citationFailed && outcome === "not_completed" ? ["citation_check_failed" as const] : [])],
  }, [stopReason, judgmentError]);
}
