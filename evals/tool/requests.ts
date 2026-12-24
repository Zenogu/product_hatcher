// 案例 → 產品實際會送出的請求。請求的外框一律由產品的函式產生，文字由產品的提示代入函式產生；這裡只補案例沒寫的欄位。不連線。
import type Anthropic from "@anthropic-ai/sdk";
import { analysisInputs, analysisRequest } from "../../src/server/analysis/request.ts";
import type { RunRecord } from "../../src/server/analysis/record.ts";
import { createModel, type Model, type ModelRequest } from "../../src/server/model/index.ts";
import { buildRequest as prepRequest } from "../../src/server/prep/generate.ts";
import { buildRequest as changeRequest } from "../../src/server/revision/ask.ts";
import { judge, type JudgeInput } from "../../src/server/runner/judge.ts";
import { renderPrompt } from "../../src/server/runner/prompt.ts";
import { createTalk } from "../../src/server/runner/talk.ts";
import { defaultLimits, modelSettings } from "../../src/server/runs/setup.ts";
import type { Storage } from "../../src/server/storage/index.ts";
import { validator } from "../../src/shared/contracts.ts";
import { replayProgress, sha256 } from "../../src/shared/derive.ts";
import type { ActionEvent } from "../../src/shared/generated/action-event.schema.d.ts";
import type { AnalysisActions, AttemptResults, EvidenceTexts, JudgeActions } from "../../src/shared/generated/model-inputs.schema.d.ts";
import type { ModelObservation, ToolResult } from "../../src/shared/generated/observation.schema.d.ts";
import type { Evidence } from "../../src/shared/generated/evidence.schema.d.ts";
import type { Persona } from "../../src/shared/generated/persona-set.schema.d.ts";
import type { Task } from "../../src/shared/generated/task-specification.schema.d.ts";
import { OFFICIAL_URL } from "../../tests/live/guard.ts";
import type { ModelId } from "../../tests/live/pricing.ts";
import { personasOf, type EvalCase } from "./cases.ts";

export type Prepared = {
  caseId: string; request: ModelRequest; requestSha256: string;
  /** 對話中由案例提供的「模型先前回覆」；費用守門不看 assistant 內容，要另外以位元組數計入。 */
  historyTokens: number;
  /** 案例沒有寫、由工具補上的輸入。 */
  filled: string[];
  /** 出現在請求裡的 withheld 欄位名稱；不是空的就不可送出（H5）。 */
  leaks: string[];
};

const asIs = (text: string) => text;
const NOT_GIVEN = "評估案例沒有提供這項內容";

/** 只借用產品載入提示的方式；這個連線沒有金鑰，不會送出任何請求。 */
export const loadModel = (modelId: ModelId): Model => createModel({ modelId, baseURL: OFFICIAL_URL, secrets: { apiKey: async () => null } });

// ---- 補齊畫面 ----

/** 案例的畫面是節錄：補上契約必填的欄位。位置只是示意，由上往下排開、互不重疊。 */
export function fullObservation(partial: NonNullable<EvalCase["current_observation"]>, observationIndex = 1): ModelObservation {
  const elements = (partial.elements ?? []).map((e, i) => ({ box: { x: 40, y: 120 + i * 60, width: 320, height: 40 }, enabled: true, states: [], value: null, options: null, ...e }));
  const observation = {
    observationIndex, viewport: { width: 1280, height: 800, deviceScaleFactor: 1 }, scroll: { x: 0, y: 0 }, canScroll: { up: false, down: false, left: false, right: false },
    visibleText: elements.flatMap((e) => e.visibleLabel ?? []).join("\n"), visibleTextTruncated: false, dialog: null, openTabs: 1, ...partial, elements,
  };
  if (!validator<ModelObservation>("observation.schema.json")(observation)) throw new Error("補齊後的畫面不符合契約");
  return observation;
}

// ---- 操作與證據紀錄 ----

type CaseAction = JudgeActions[number] & Partial<Pick<AnalysisActions[number], "attemptId" | "modelReason">>;
/** 案例的操作與證據 → 產品保存的紀錄格式，才能交給產品的組請求與核對函式。 */
export function caseRecords(actions: readonly CaseAction[], evidence: EvidenceTexts): { actions: ActionEvent[]; evidence: Evidence[] } {
  // 案例沒有畫面雜湊，以可見文字代替。
  const screen = new Map(evidence.map((e) => [e.evidenceId, sha256(e.visibleText)]));
  const byAttempt = Map.groupBy(actions, (a) => a.attemptId ?? "att_1");
  const events = [...byAttempt].flatMap(([attemptId, own]) => {
    // 與 check-cases.mjs 相同：進展以案例寫明的為準，連續次數由契約算法重算。
    const trail = replayProgress(own.map((a) => ({ key: `${a.kind}:${a.targetLabel}`, before: "a", after: a.progressResult === "no_progress" ? "a" : a.actionId })));
    return own.map((a, i) => ({
      actionId: a.actionId, attemptId, phase: "task", sequence: i + 1, kind: a.kind, target: a.targetLabel === null ? null : { elementId: null, role: null, label: a.targetLabel, region: null, box: null },
      params: a.kind === "select_option" ? { optionLabel: a.inputText } : { text: a.inputText }, status: a.status, settled: true, error: a.errorCode === null ? null : { code: a.errorCode, message: a.errorCode },
      progressResult: a.progressResult, noProgressStreak: trail[i]!.noProgressStreak, sameActionKey: `${a.kind}:${a.targetLabel}`, modelReason: a.modelReason ?? null,
      beforeEvidenceId: own[i - 1]?.afterEvidenceId ?? null, afterEvidenceId: a.afterEvidenceId,
    }));
  });
  const owner = (id: string) => actions.find((a) => a.afterEvidenceId === id)?.attemptId ?? "att_1";
  return {
    actions: events as unknown as ActionEvent[],
    evidence: evidence.map((e) => ({ ...e, attemptId: owner(e.evidenceId), phase: "task", sha256: screen.get(e.evidenceId), progressSha256: screen.get(e.evidenceId) })) as unknown as Evidence[],
  };
}

function fillerTask(taskId: string): Task {
  return {
    taskId, name: NOT_GIVEN, goal: NOT_GIVEN, personaScope: "all", availableData: [],
    startConditions: { startUrl: "https://site.example/", session: "fresh", login: "not_required", credentialRef: null, requiredData: [], prerequisiteTaskIds: [] },
    successCriteria: [{ criterionId: "crt_1", description: NOT_GIVEN, check: "semantic", expected: null }], maxActions: 30, noProgressLimit: 4,
    allowedScope: { origins: ["https://site.example"], description: NOT_GIVEN }, stopBoundaries: [], missingConditionHandling: NOT_GIVEN,
  } as Task;
}
const fillerPersona = (personaId: string): Persona => {
  const six = personasOf("PER-03"), n = Number(personaId.replace(/\D/g, "")) || 1;
  return { personaId, ...six[(n - 1) % six.length]!, strategySummary: NOT_GIVEN } as Persona;
};

/** ISS 案例 → 一輪測試的紀錄。 */
export function issueRecord(c: EvalCase, model: Pick<Model, "modelId" | "prompts">): RunRecord {
  const results = c.input.attempt_results as AttemptResults, unique = (ids: string[]) => [...new Set(ids)];
  const personas = c.input.personas_and_strategies ?? unique(results.map((a) => a.personaId)).map(fillerPersona);
  return {
    run: {
      runId: "run_eval", snapshot: { project: { summary: c.input.project_brief ?? NOT_GIVEN }, personaSet: { personas }, taskSpecification: { tasks: c.input.task_specification ?? unique(results.map((a) => a.taskId)).map(fillerTask) }, model: modelSettings(model) },
    },
    attempts: results.map((a, order) => ({ ...a, order })), ...caseRecords(c.input.action_logs, c.input.evidence), analysis: null,
  } as unknown as RunRecord;
}

// ---- 各步驟 ----

/** 案例給了什麼就送什麼，所以文字用案例輸入代入；其餘（工具、上限、effort、快取設定）保留產品產生的。 */
function withCaseText(request: ModelRequest, prompt: Parameters<typeof renderPrompt>[0], inputs: Record<string, unknown>): ModelRequest {
  const { system, user } = renderPrompt(prompt, inputs, asIs), [first, ...rest] = request.messages;
  const content = typeof first!.content === "string" ? user : first!.content.map((block, i) => (i === 0 && block.type === "text" ? { ...block, text: user } : block));
  return { ...request, system, messages: [{ ...first!, content } as Anthropic.MessageParam, ...rest] };
}

/** 和產品相同：模型先要求觀察，才在工具結果中看到第一個畫面；之後每個操作各有一筆結果。 */
function actionRequest(c: EvalCase, model: Model): ModelRequest {
  const prompt = model.prompts.get("action-decision")!, history = c.tool_history ?? [];
  const talk = createTalk({ prompt, step: modelSettings(model).steps["action-decision"], persona: fillerPersona("per_1"), task: fillerTask("tsk_1"), credentialRef: null, redact: asIs });
  const say = (index: number, name: string, input: Record<string, unknown>, result: ToolResult) => {
    if (!validator("observation.schema.json#/$defs/toolResult")(result)) throw new Error(`${c.id} 第 ${index} 筆工具結果不符合契約`);
    talk.add([{ type: "tool_use", id: `toolu_eval_${index}`, name, input }] as unknown as Anthropic.Message["content"], result, null);
  };
  // 有操作歷史時，案例只寫最後的畫面；只有每一步都沒有改變畫面，才能確定先前也是同一個畫面。
  if (history.some((h) => !h.result.observation && h.result.visibleChange !== false)) throw new Error(`${c.id} 的操作歷史改變了畫面，卻沒有附上當時的畫面`);
  const screen = (index: number) => fullObservation(c.current_observation!, index);
  say(1, "wait_and_observe", { reason: "先看目前的畫面。" }, { ok: true, actionStatus: null, errorCode: null, message: "這是目前的畫面。", visibleChange: null, observation: screen(1) });
  for (const [i, h] of history.entries()) say(i + 2, h.tool, h.input, { ...h.result, observation: h.result.observation ?? screen(i + 2) } as ToolResult);
  return withCaseText(talk.request(), prompt, c.input);
}

/** 執行產品的判定函式，在送出的那一刻攔下請求。 */
export async function productJudgeRequest(c: EvalCase, model: Model): Promise<ModelRequest> {
  let captured: ModelRequest | null = null;
  const { input } = c, records = caseRecords(input.action_log, input.evidence);
  await judge({
    snapshot: { limits: defaultLimits(), model: modelSettings(model), target: { kind: "project_url" }, project: { url: "https://site.example/" } } as unknown as JudgeInput["snapshot"],
    task: { ...fillerTask("tsk_1"), goal: input.task_goal, successCriteria: input.success_criteria.map((x: object) => ({ ...x, check: "semantic", expected: null })) } as Task,
    startCheck: { ...input.start_conditions, evidenceIds: [] }, stopReason: input.executor_stop_reason === "persona_ended" ? "persona_gave_up" : input.executor_stop_reason,
    ...records, screenshots: [], redact: asIs, signal: new AbortController().signal,
    model: { prompts: model.prompts, send: async (request) => { captured = request; throw new Error("只取得請求內容，不送出"); } },
  });
  if (!captured) throw new Error(`${c.id} 沒有產生判定請求`);
  return captured;
}

/** 案例只有文字畫面。產品一定會附截圖，所以先放佔位圖，再把圖片拿掉，避免用空白圖誤導模型。 */
function prepCaseRequest(c: EvalCase, model: Model): ModelRequest {
  const promptId = c.prompt as "persona-generation" | "task-specification";
  const request = prepRequest(promptId, model.prompts.get(promptId)!.text, { ...c.input, start_page_observation: fullObservation(c.input.start_page_observation) }, Buffer.alloc(0), asIs);
  return { ...request, messages: request.messages.map((m) => ({ ...m, content: (m.content as Anthropic.ContentBlockParam[]).filter((b) => b.type !== "image") }) as Anthropic.MessageParam) };
}

const CHANGE_DEFAULTS = { previous_changes: [], user_adjustment: null };
const noStorage = { readPng: async () => null } as unknown as Storage;

async function build(c: EvalCase, model: Model): Promise<{ request: ModelRequest; filled: string[] }> {
  const missing = (names: string[]) => names.filter((name) => !(name in c.input));
  switch (c.prompt) {
    case "persona-generation": case "task-specification": return { request: prepCaseRequest(c, model), filled: [] };
    case "action-decision": return { request: actionRequest(c, model), filled: [] };
    case "outcome-judgment": return { request: withCaseText(await productJudgeRequest(c, model), model.prompts.get(c.prompt)!, c.input), filled: [] };
    case "issue-analysis": {
      const record = issueRecord(c, model), sent = analysisInputs(record) as Record<string, unknown>;
      // 換算成產品的紀錄再組回來，案例寫的每一項都必須一字不差。
      for (const [name, value] of Object.entries(c.input)) if (JSON.stringify(sent[name]) !== JSON.stringify(value)) throw new Error(`${c.id} 的 ${name} 經過產品的函式後內容改變`);
      return { request: await analysisRequest(record, model.prompts.get(c.prompt)!, noStorage, asIs), filled: missing(Object.keys(sent)) };
    }
    case "static-change-plan": return { request: changeRequest(c.prompt, model.prompts.get(c.prompt)!.text, { ...CHANGE_DEFAULTS, ...c.input }, asIs), filled: missing(Object.keys(CHANGE_DEFAULTS)) };
    case "static-change-edits": return { request: changeRequest(c.prompt, model.prompts.get(c.prompt)!.text, c.input, asIs), filled: [] };
  }
}

/** withheld 內容是否混入請求。工具結果是 JSON 字串，所以也比對跳脫後的寫法。 */
export function findLeaks(request: ModelRequest, withheld: Record<string, string> = {}): string[] {
  const texts: string[] = [];
  JSON.stringify(request, (key, value) => { texts.push(key); if (typeof value === "string") texts.push(value); return value; });
  return Object.entries(withheld).filter(([, secret]) => {
    const once = JSON.stringify(secret).slice(1, -1), twice = JSON.stringify(once).slice(1, -1);
    return [secret, once, twice].some((form) => texts.some((text) => text.includes(form)));
  }).map(([name]) => name);
}

export async function prepareCase(c: EvalCase, model: Model): Promise<Prepared> {
  const { request, filled } = await build(c, model);
  return {
    caseId: c.id, request, requestSha256: sha256(JSON.stringify(request)), filled, leaks: findLeaks(request, c.withheld),
    historyTokens: request.messages.filter((m) => m.role === "assistant").reduce((n, m) => n + Buffer.byteLength(JSON.stringify(m)), 0),
  };
}
