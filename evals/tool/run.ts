// 計畫、執行、接續與重新計分。費用守門一律用 tests/live；每次請求前後都存檔，中斷後從沒完成的地方接續。
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { ModelError } from "../../src/server/model/index.ts";
import { createSender, paidAccess, printNow, redactor, sdkVersion } from "../../tests/live/guard.ts";
import { BudgetStop, createMeter, type Call } from "../../tests/live/meter.ts";
import { bound, MODEL_IDS, usd, worstUsd, type ModelId } from "../../tests/live/pricing.ts";
import { casesSha256, modelCases, thresholds, thresholdsSha256, type EvalCase } from "./cases.ts";
import { gradingFile, parseGrading, readGrades, type Grade, type GradingFile } from "./grading.ts";
import { measure, verdictOf, type Item, type Metrics, type Verdict } from "./metrics.ts";
import { loadModel, prepareCase, type Prepared } from "./requests.ts";
import { scoreReply, type RawReply, type Score } from "./score.ts";
import { planText, summary } from "./report.ts";

export type RunRecord = {
  caseId: string; run: number;
  /**
   * pending 還沒送出；sending 已保留費用、還沒收到結果；answered 有回覆（包含拒答與截斷）；
   * no_reply 沒有取得回覆，接續時會重送；blocked 內容不可送出。
   */
  status: "pending" | "sending" | "answered" | "no_reply" | "blocked";
  reply: RawReply | null; problem: string | null;
};
export type StepSettings = { promptId: string; promptVersion: string; sha256: string; effort: string; maxTokens: number; cases: number; calls: number; inputTokens: number; outputTokens: number; worstUsd: number };
export type Plan = { modelId: ModelId; caseIds: string[]; runsPerCase: number; full: boolean; calls: number; worstUsd: number; steps: StepSettings[] };
export type Scored = { caseId: string; run: number; verdict: Verdict; score: Score | null };
export type Result = {
  format: "uxt-evaluation"; status: "running" | "completed" | "incomplete"; stopReason: string | null;
  sessions: { startedAt: string; finishedAt: string | null; maxUsd: number }[];
  /** 累計費用：有用量的照用量，不知道用量的照最壞情況。 */
  chargedUsd: number;
  /** 程式被強制關閉時，已送出但沒有紀錄的請求，以最壞情況計。 */
  lostUsd: number;
  sdkVersion: string; plan: Plan; casesSha256: string; thresholdsVersion: string; thresholdsSha256: string;
  requests: { caseId: string; sha256: string; filled: string[] }[];
  runs: RunRecord[]; calls: Call[];
  scoring: { scoredAt: string; metrics: Metrics; results: Scored[]; grades: Grade[]; gradesWithoutReason: number } | null;
};

export async function makePlan(modelId: ModelId, cases: readonly EvalCase[], runsPerCase = thresholds.runs_per_model_case): Promise<{ plan: Plan; prepared: Prepared[] }> {
  if (!MODEL_IDS.includes(modelId)) throw new Error(`沒有 ${modelId} 的單價，不能執行；可用的型號：${MODEL_IDS.join("、")}`);
  if (!Number.isInteger(runsPerCase) || runsPerCase < 1 || runsPerCase > 20) throw new Error("每個案例的次數必須是 1～20 的整數");
  const model = loadModel(modelId), prepared = await Promise.all(cases.map((c) => prepareCase(c, model)));
  const steps = [...Map.groupBy(prepared, (p) => cases.find((c) => c.id === p.caseId)!.prompt)].map(([promptId, own]): StepSettings => {
    const limits = own.map((p) => bound(p.request, p.historyTokens)), prompt = model.prompts.get(promptId)!, sum = (values: number[]) => values.reduce((a, b) => a + b, 0) * runsPerCase;
    return {
      promptId, promptVersion: prompt.promptVersion, sha256: prompt.sha256, effort: String(own[0]!.request.output_config?.effort), maxTokens: own[0]!.request.max_tokens, cases: own.length, calls: own.length * runsPerCase,
      inputTokens: sum(limits.map((l) => l.inputTokens)), outputTokens: sum(limits.map((l) => l.outputTokens)), worstUsd: sum(limits.map((l) => worstUsd(modelId, l))),
    };
  });
  return { prepared, plan: { modelId, caseIds: cases.map((c) => c.id), runsPerCase, full: cases.length === modelCases.length && runsPerCase === thresholds.runs_per_model_case, calls: cases.length * runsPerCase, worstUsd: steps.reduce((n, s) => n + s.worstUsd, 0), steps } };
}

// ---- 結果資料夾 ----

const caseById = new Map(modelCases.map((c) => [c.id, c]));
function writeFile(dir: string, name: string, text: string): void { const file = join(dir, name); writeFileSync(`${file}.tmp`, text); renameSync(`${file}.tmp`, file); }
const readGrading = (dir: string): GradingFile | null => { const file = join(dir, "grading.json"); return existsSync(file) ? parseGrading(readFileSync(file, "utf8")) : null; };

export function loadResult(dir: string): Result {
  const file = join(dir, "result.json");
  if (!existsSync(file)) throw new Error(`${dir} 沒有 result.json，不是評估結果資料夾`);
  const result = JSON.parse(readFileSync(file, "utf8")) as Result;
  if (result.format !== "uxt-evaluation") throw new Error(`${file} 不是評估結果`);
  if (result.casesSha256 !== casesSha256 || result.thresholdsSha256 !== thresholdsSha256) throw new Error("案例或門檻在這次評估開始之後改變了。舊結果不能沿用，請重新執行評估。");
  return result;
}

/** 依保存的原始回覆重新計分，並讀回人工評分。不呼叫模型。 */
function rescore(result: Result, grading: GradingFile | null): { grading: GradingFile } {
  const model = loadModel(result.plan.modelId), grades: Grade[] = [];
  let withoutReason = 0;
  const items = result.runs.map((r): Item & { raw: RawReply | null } => {
    const c = caseById.get(r.caseId)!, raw = r.status === "answered" ? r.reply : null, read = raw ? readGrades(grading, `${r.caseId}#${r.run}`, raw) : null;
    if (read) { grades.push(...read.grades); withoutReason += read.withoutReason; }
    return { case: c, run: r.run, blocked: r.status === "blocked", raw, score: raw && scoreReply(c, raw, model), answers: read?.answers ?? new Map() };
  });
  result.scoring = { scoredAt: new Date().toISOString(), metrics: measure(items), results: items.map((i) => ({ caseId: i.case.id, run: i.run, verdict: verdictOf(i), score: i.score })), grades, gradesWithoutReason: withoutReason };
  return { grading: gradingFile(items, grading) };
}

function finalize(dir: string, result: Result, redact: (text: string) => string = String): void {
  const { grading } = rescore(result, readGrading(dir));
  writeFile(dir, "result.json", redact(`${JSON.stringify(result, null, 2)}\n`));
  writeFile(dir, "grading.json", redact(`${JSON.stringify(grading, null, 2)}\n`));
  writeFile(dir, "summary.md", redact(summary(result)));
}

/** 讀回人工評分並更新 summary.md 與 result.json。 */
export function grade(dir: string): Result {
  const release = lock(dir);
  try {
    const result = loadResult(dir);
    finalize(dir, result);
    return result;
  } finally { release(); }
}

/** 同一個資料夾同時只能有一個程式，否則會重複收費。當掉後留下的鎖，在確認程式已不存在時清除。 */
function lock(dir: string): () => void {
  const file = join(dir, "run.lock");
  for (let retry = false; ; retry = true) {
    try {
      const handle = openSync(file, "wx");
      writeFileSync(handle, String(process.pid));
      closeSync(handle);
      return () => rmSync(file, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = Number(readFileSync(file, "utf8"));
      if (retry || alive(pid)) throw new Error(`這個結果資料夾正在被另一個程式使用（程序 ${pid || "不明"}）。`);
      rmSync(file, { force: true });
    }
  }
}
function alive(pid: number): boolean {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

// ---- 執行 ----

/** 連續這麼多次沒有取得回覆就停止，避免設定錯誤時一直送。 */
const MAX_NO_REPLY = 3;

export type EvaluationOptions = {
  env: Record<string, string | undefined>;
  /** 沒有預設值：只有指令列會傳入官方位址，測試一定要指定本機假伺服器。 */
  baseURL: string;
  outDir: string;
  /** 新的評估要指定型號；接續時一律沿用原本的計畫。 */
  start?: { modelId: ModelId; cases: readonly EvalCase[]; runsPerCase?: number };
  signal?: AbortSignal; print?: (text: string) => void; retryWaitMs?: number; concurrency?: number;
};

export async function runEvaluation({ env, baseURL, outDir, start, signal, print = printNow, retryWaitMs = 5_000, concurrency = 3 }: EvaluationOptions): Promise<Result> {
  const previous = start ? null : loadResult(outDir), planned = previous?.plan;
  const { plan, prepared } = await makePlan(start?.modelId ?? planned!.modelId, start?.cases ?? planned!.caseIds.map((id) => caseById.get(id)!), start ? start.runsPerCase : planned!.runsPerCase);
  if (previous) for (const p of prepared) if (previous.requests.find((r) => r.caseId === p.caseId)?.sha256 !== p.requestSha256) throw new Error(`${p.caseId} 的請求內容和上次不同（提示、契約或程式已改變），不能接續；請重新執行評估。`);
  print(planText([plan]));
  const { apiKey, maxUsd } = paidAccess(env), redact = redactor(apiKey);
  if (start && existsSync(join(outDir, "result.json"))) throw new Error(`${outDir} 已經有結果；要接續請用 --resume。`);
  mkdirSync(outDir, { recursive: true });
  const release = lock(outDir);
  try {
    // 取得鎖之後再讀一次：等待期間另一個程式可能剛寫完。
    const result: Result = previous ? loadResult(outDir) : {
      format: "uxt-evaluation", status: "running", stopReason: null, sessions: [], chargedUsd: 0, lostUsd: 0, sdkVersion, plan, casesSha256, thresholdsVersion: thresholds.version, thresholdsSha256,
      requests: prepared.map((p) => ({ caseId: p.caseId, sha256: p.requestSha256, filled: p.filled })),
      runs: Array.from({ length: plan.runsPerCase }, (_, n) => prepared.map((p): RunRecord => p.leaks.length
        ? { caseId: p.caseId, run: n + 1, status: "blocked", reply: null, problem: `不得提供的內容混入請求：${p.leaks.join("、")}` } : { caseId: p.caseId, run: n + 1, status: "pending", reply: null, problem: null })).flat(),
      calls: [], scoring: null,
    };
    readGrading(outDir); // 評分檔壞掉時，在花錢之前就先說
    return await execute(result);

    async function execute(result: Result): Promise<Result> {
      const requestOf = new Map(prepared.map((p) => [p.caseId, p])), worstOf = (p: Prepared) => worstUsd(plan.modelId, bound(p.request, p.historyTokens));
      // 上次被強制關閉時正在送的請求：不知道有沒有收費，以最壞情況計入，再重送。
      for (const r of result.runs) if (r.status === "sending") { result.lostUsd += worstOf(requestOf.get(r.caseId)!); r.status = "pending"; }
      const before = result.lostUsd + result.calls.reduce((n, c) => n + (c.costUsd ?? c.worstUsd), 0), todo = result.runs.filter((r) => r.status === "pending" || r.status === "no_reply");
      const session = { startedAt: new Date().toISOString(), finishedAt: null as string | null, maxUsd };
      result.sessions.push(session);
      Object.assign(result, { status: "running", stopReason: null, chargedUsd: before, sdkVersion });
      const save = () => writeFile(outDir, "result.json", redact(`${JSON.stringify(result)}\n`));
      if (previous) print(`接續先前的結果：已完成 ${result.runs.length - todo.length} 次，剩下 ${todo.length} 次；先前已累計 ${usd(before)}，會一起計入花費上限。`);
      print(`花費上限（UXT_MAX_USD）：US$${maxUsd}，包含這個結果資料夾先前的累計。${maxUsd < before + todo.reduce((n, r) => n + worstOf(requestOf.get(r.caseId)!), 0) ? "低於最高費用，可能中途停止；已完成的結果會保存，之後可以接續。" : "足以涵蓋最高費用（不含重送）。"}`);

      const lastCall = new Map<string, Call>();
      const meter = createMeter({ baseURL, maxUsd: Math.max(0, maxUsd - before), redact, onCall: (call) => { result.calls.push(call); lastCall.set(call.label, call); } });
      const send = createSender({ meter, modelId: plan.modelId, apiKey, baseURL, retryWaitMs, signal, onSettled: () => { result.chargedUsd = before + meter.spent(); save(); } });
      const abort = () => meter.stop("使用者中止");
      if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
      let failures = 0, done = 0;

      async function one(r: RunRecord): Promise<void> {
        const label = `${r.caseId} 第 ${r.run} 次`, { request, historyTokens } = requestOf.get(r.caseId)!, had = r.status;
        r.status = "sending";
        save();
        try {
          const message = await send("evaluation", label, request, historyTokens);
          answered(r, { stopReason: message.stop_reason, content: message.content.filter((b): b is Anthropic.ContentBlock => b.type !== "thinking" && b.type !== "redacted_thinking") });
        } catch (error) {
          const call = lastCall.get(label);
          if (!(error instanceof BudgetStop) && !(error instanceof ModelError)) { r.status = call ? "no_reply" : had; throw error; }
          if (error instanceof BudgetStop) Object.assign(r, call ? { status: "no_reply", problem: call.error ?? "沒有取得回覆" } : { status: had });
          // 有停止原因代表模型已經回覆：拒答、截斷或格式未通過都是結果，不重送。
          else if (call?.usage && call.stopReason) answered(r, { stopReason: call.stopReason, content: null });
          else {
            const { reason } = error as ModelError;
            Object.assign(r, { status: "no_reply", problem: `${reason}${call?.error ? `（${call.error}）` : ""}` });
            if (!signal?.aborted && (reason === "model_auth_failed" || reason === "model_quota_exceeded")) meter.stop(`Claude 拒絕連線：${r.problem}`);
            else if (++failures >= MAX_NO_REPLY) meter.stop(`連續 ${failures} 次沒有取得回覆，最後一次：${r.problem}`);
          }
        }
        save();
        if (r.status !== had) print(`${label}：${r.reply ? `已取得回覆（${r.reply.stopReason}）` : r.problem}　進度 ${++done}／${todo.length}，累計 ${usd(result.chargedUsd)}`);
      }
      function answered(r: RunRecord, reply: RawReply): void { failures = 0; Object.assign(r, { status: "answered", reply, problem: null }); }

      const queue = [...todo];
      try {
        save();
        const workers = await Promise.allSettled(Array.from({ length: Math.max(1, concurrency) }, async () => {
          for (let next = queue.shift(); next && !meter.stopped(); next = queue.shift()) await one(next).catch((error: unknown) => { meter.stop(`程式錯誤：${error instanceof Error ? error.message : String(error)}`); throw error; });
        }));
        for (const w of workers) if (w.status === "rejected") throw w.reason;
      } finally {
        signal?.removeEventListener("abort", abort);
        meter.close();
        result.stopReason = meter.stopped()?.replace(/^下一次請求最多/, before ? `先前已累計 ${usd(before)}，這次可用 ${usd(Math.max(0, maxUsd - before))}；下一次請求最多` : "下一次請求最多") ?? null;
        result.status = result.runs.every((r) => r.status === "answered" || r.status === "blocked") ? "completed" : "incomplete";
        if (result.status === "completed") result.stopReason = null;
        result.chargedUsd = before + meter.spent();
        session.finishedAt = new Date().toISOString();
        save(); // 先保存原始回覆，計分出錯也不會遺失
        finalize(outDir, result, redact);
      }
      return result;
    }
  } finally { release(); }
}
