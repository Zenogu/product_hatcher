// 任務迴圈測試共用：暫存資料夾、照劇本回答的假 Claude，以及用契約規則核對整份紀錄。
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { expect, onTestFinished } from "vitest";
import type { TaskBrowser, ToolCall } from "../../../src/server/browser/index.ts";
import { createModel } from "../../../src/server/model/index.ts";
import { openRunLog, pendingAttempt, runAttempt, type AttemptOptions, type AttemptResult } from "../../../src/server/runner/index.ts";
import { createRedactor } from "../../../src/server/secrets/redact.ts";
import { files, openStorage, type Storage } from "../../../src/server/storage/index.ts";
import type { SuccessJudgment } from "../../../src/shared/generated/model-outputs.schema.d.ts";
import type { ModelObservation, ToolResult } from "../../../src/shared/generated/observation.schema.d.ts";
import type { RunEvent } from "../../../src/shared/generated/run-event.schema.d.ts";
import type { Run } from "../../../src/shared/generated/run.schema.d.ts";
import type { Task } from "../../../src/shared/generated/task-specification.schema.d.ts";
import { example, fakeClaude, message, ROOT, tempDir, type Seen } from "../server/helpers.ts";

const rules: any = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);
/** 範例快照記的是較舊的提示；測試用目前的版本，和建立新的一輪時相同。 */
const { prompts }: { prompts: { id: string; version: string; sha256: string }[] } = JSON.parse(readFileSync(new URL("prompts/manifest.json", ROOT), "utf8"));
export const LOGIN = { username: "demo-buyer", password: "FAKE-shop-password-1" };

// ---- 假 Claude ----
export type View = { result: ToolResult | null; observation: ModelObservation; turn: number; id: (label: string | null, role?: string) => string };
export type Answer = ToolCall | { raw: unknown[]; stop?: string } | ((response: ServerResponse) => void);
export type Brain = (view: View) => Answer | Promise<Answer>;
export const look: ToolCall = { name: "wait_and_observe", input: { reason: "先看畫面" } };
export const finish = (claim: string, explanation = "畫面上看到的依據"): ToolCall => ({ name: "finish_task", input: { claim, explanation } });
export const press = (view: View, label: string | null, role?: string): ToolCall => ({ name: "click", input: { elementId: view.id(label, role), x: null, y: null, clickCount: 1, reason: `畫面上有「${label}」` } });
/** 契約要求至少一條；沒有語意條件時補一條，程式會忽略它。 */
export const verdict = (criteria: SuccessJudgment["criteria"][number][], blocked: Partial<SuccessJudgment> = {}): SuccessJudgment => ({ criteria: (criteria.length ? criteria : [notMet("crt_none")]) as SuccessJudgment["criteria"], blockedReason: null, blockedRationale: null, blockedEvidenceIds: [], ...blocked });
export const metBy = (criterionId: string, evidenceId: string, quote: string | null = null) => ({ criterionId, verdict: "met" as const, rationale: "畫面上看得到", quote, evidenceIds: [evidenceId] });
export const notMet = (criterionId: string) => ({ criterionId, verdict: "not_met" as const, rationale: "畫面上沒有出現", quote: null, evidenceIds: [] });

/** 依序做這些步驟，做完就重複最後一個。第一步固定先看畫面。 */
export const steps = (...list: (ToolCall | Brain)[]): Brain => { let n = 0; return (view) => { const next = view.turn === 1 ? look : list[Math.min(n++, list.length - 1)]!; return typeof next === "function" ? next(view) : next; }; };
/** 判定請求中列出的證據。 */
export const evidenceIn = (body: any): { evidenceId: string; visibleText: string }[] => JSON.parse(/標示）：\n(\[.*\])\n/.exec(body.messages[0].content[0].text)![1]!);
export type JudgeAnswer = SuccessJudgment | { raw: unknown[]; stop?: string } | ((response: ServerResponse) => void);
export type Judge = (body: any, attempt: number) => JudgeAnswer | Promise<JudgeAnswer>;
const NO_JUDGE: Judge = () => { throw new Error("不應該送出判定請求"); };

export async function claude(brain: Brain, judge: Judge = NO_JUDGE) {
  let turn = 0, judged = 0, last: ModelObservation | null = null;
  const decisions: any[] = [], judgments: any[] = [], failures: unknown[] = [];
  const server = await fakeClaude([(response, { body }: Seen) => {
    void (async () => {
      if (body.tools) {
        decisions.push(body);
        const blocks = body.messages.at(-1).content, result: ToolResult | null = Array.isArray(blocks) ? JSON.parse(blocks[0].content[0].text) : null;
        last = result?.observation ?? last;
        const view: View = { result, turn: ++turn, get observation() { if (!last) throw new Error("模型還沒看過畫面"); return last; }, id: (label, role) => {
          const found = view.observation.elements.filter((e) => e.visibleLabel === label && (!role || e.role === role));
          if (found.length !== 1) throw new Error(`「${label}」有 ${found.length} 個：${view.observation.elements.map((e) => `${e.role}:${e.visibleLabel}`).join("、")}`);
          return found[0]!.elementId;
        } };
        const answer = await brain(view);
        if (typeof answer === "function") return answer(response);
        if ("raw" in answer) return message(answer.stop ?? "tool_use", answer.raw)(response, null as never);
        return message("tool_use", [{ type: "thinking", thinking: "", signature: `sig-${turn}` }, { type: "tool_use", id: `toolu_${turn}`, name: answer.name, input: answer.input }])(response, null as never);
      }
      judgments.push(body);
      const answer = await judge(body, ++judged);
      if (typeof answer === "function") return answer(response);
      if ("raw" in answer) return message(answer.stop ?? "end_turn", answer.raw)(response, null as never);
      message("end_turn", [{ type: "text", text: JSON.stringify(answer) }])(response, null as never);
    })().catch((error) => { failures.push(error); response.destroy(); });
  }]);
  return { url: server.url, requests: server.requests, decisions, judgments, failures };
}

// ---- 一輪測試 ----
type TaskChange = Partial<Omit<Task, "startConditions" | "successCriteria">> & { successCriteria?: Task["successCriteria"][number][]; startConditions?: Partial<Task["startConditions"]> };
export type WorldOptions = {
  origin?: string; tasks?: TaskChange[]; limits?: Partial<Run["snapshot"]["limits"]>; giveUpAfter?: 2 | 4 | 6; target?: Run["snapshot"]["target"];
  login?: typeof LOGIN | null;
  /** 契約規定至少一分鐘；測試只在記憶體中縮短，不寫入檔案。 */
  attemptTimeoutMs?: number;
  /** 包住儲存，用來注入磁碟錯誤。 */
  storage?: (real: Storage) => Storage;
};
export const visible = (expected: string, criterionId = "crt_a"): Task["successCriteria"][number] => ({ criterionId, description: `畫面顯示${expected}`, check: "visible_text", expected } as Task["successCriteria"][number]);
export const semantic = (description: string, criterionId = "crt_b"): Task["successCriteria"][number] => ({ criterionId, description, check: "semantic", expected: null } as Task["successCriteria"][number]);

export async function world({ origin = "http://127.0.0.1:4173", tasks = [{}], limits = {}, giveUpAfter = 2, target, login = LOGIN, attemptTimeoutMs, storage: wrap = (x) => x }: WorldOptions = {}) {
  const run: Run = structuredClone(example("run_full/run.json").run), { snapshot } = run, spec = snapshot.taskSpecification;
  run.runId = `run_${randomUUID()}`;
  Object.assign(run, { status: "running", stopReason: null, error: null, endedAt: null, stopRequestedAt: null, analysisStatus: "not_started" });
  for (const { id, sha256, version } of prompts) if (id in snapshot.model.steps) Object.assign(snapshot.model.steps[id as "action-decision"], { promptSha256: sha256, promptVersion: `${id}-${version}` });
  snapshot.project.url = `${origin}/`;
  if (target) snapshot.target = target;
  Object.assign(snapshot.limits, limits);
  for (const p of snapshot.personaSet.personas) p.strategy.giveUpAfter = giveUpAfter;
  spec.tasks.forEach((t, i) => {
    const { startConditions, ...rest } = tasks[i] ?? {};
    Object.assign(t, { noProgressLimit: 4, maxActions: 30, stopBoundaries: [], successCriteria: [visible("答案", `crt_${i}`)], ...rest });
    t.allowedScope.origins = [origin];
    Object.assign(t.startConditions, { startUrl: `${origin}/`, requiredData: [], ...startConditions });
  });
  const real = await openStorage(tempDir()), storage = wrap(real), events: RunEvent[] = [];
  onTestFinished(() => real.close());
  await real.write(files.run(run.runId), run);
  if (attemptTimeoutMs) snapshot.limits.attemptTimeoutMs = attemptTimeoutMs;
  const attempts = snapshot.personaSet.personas.flatMap((p, i) => spec.tasks.map((t, j) => pendingAttempt(run.runId, p.personaId, t.taskId, i * spec.tasks.length + j + 1)));
  await real.write(files.attempts(run.runId), attempts);
  /** 每收到一個事件，就確認檔案裡已經有相同內容。 */
  const checks: Promise<void>[] = [];
  const log = await openRunLog({ storage, run, attempts, onEvent(event) {
    events.push(event);
    checks.push((async () => {
      expect((await real.readLog(files.events(run.runId))).some((e) => e.eventSeq === event.eventSeq)).toBe(true);
      if (event.type === "action.recorded") expect((await real.readLog(files.actions(run.runId))).find((a) => a.actionId === event.data.action.actionId)).toEqual(event.data.action);
    })());
  } });
  const stop = new AbortController();
  const secrets = { apiKey: async () => "test-key", login: async (ref: string) => (ref === "cred_test" ? login : null), redactor: async () => createRedactor(login ? Object.values(login) : []) };

  async function attempt(brain: { url: string; failures: unknown[] }, browser: TaskBrowser | AttemptOptions["browser"], { task = 0, ...more }: { task?: number } & Partial<AttemptOptions> = {}): Promise<AttemptResult> {
    const model = createModel({ modelId: "claude-opus-5-6", baseURL: brain.url, secrets });
    const result = await runAttempt({ run, attemptId: attempts[task]!.attemptId, log, browser: typeof browser === "function" ? browser : async () => browser, model, secrets, stop: stop.signal, ...more });
    if (brain.failures.length) throw brain.failures[0];
    return result;
  }
  const record = async () => ({
    attempts: (await real.read(files.attempts(run.runId)))!, actions: await real.readLog(files.actions(run.runId)), evidence: await real.readLog(files.evidence(run.runId)), events: await real.readLog(files.events(run.runId)),
  });
  /** 檔案、事件與 contracts/scripts/rules.mjs 都一致。分組與圖表等規則不在這裡檢查。 */
  async function audit({ attempt: last }: AttemptResult) {
    await Promise.all(checks);
    const saved = await record(), found: { rule: string; message: string }[] = [];
    expect(saved.attempts.find((a) => a.attemptId === last.attemptId)).toEqual(last);
    expect(saved.events).toEqual(events);
    expect(events.map((e) => e.eventSeq)).toEqual(events.map((_, i) => i + 1));
    for (const e of saved.evidence) expect(await real.readPng(files.evidenceImage(run.runId, e.evidenceId))).not.toBeNull();
    const empty = { status: "not_started", issues: [], observations: [], runId: run.runId };
    rules.bundleRules({ run, ...saved, analysis: empty, completeness: "partial", chart: { filter: { personaIds: [], taskIds: [] } }, resources: [] }, { errors: [], check: (ok: boolean, rule: string, text: string) => { if (!ok) found.push({ rule, message: text }); } });
    expect(found.filter((f) => ["R01", "R06", "R07", "R08", "R09", "R10", "R11", "R16", "R17", "R18", "R23"].includes(f.rule))).toEqual([]);
    expect(JSON.stringify(saved)).not.toContain(LOGIN.password);
    return saved;
  }
  return { run, tasks: spec.tasks, attempts, log, events, stop, storage: real, attempt, record, audit };
}

/** ENG-15：每次請求都只在上一次的後面增加內容，系統提示與工具不變。 */
export function onlyAppends(bodies: any[]): void {
  for (const [i, body] of bodies.entries()) {
    const before = bodies[i - 1];
    if (!before) continue;
    expect(body.messages.slice(0, before.messages.length)).toEqual(before.messages);
    expect([body.system, body.tools]).toEqual([before.system, before.tools]);
  }
}
export const evalCases = (file: string): any[] => JSON.parse(readFileSync(new URL(join("evals/cases", file).replaceAll("\\", "/"), ROOT), "utf8"));
