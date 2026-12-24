// 組成 issue-analysis 的模型請求：只放契約（model-steps.v1.json）列出的輸入。
import type Anthropic from "@anthropic-ai/sdk";
import { validator } from "../../shared/contracts.ts";
import { returnedActionIds } from "../../shared/derive.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { AnalysisActions, AttemptResults, EvidenceTexts, PersonasForAnalysis, Tasks } from "../../shared/generated/model-inputs.schema.d.ts";
import type { ModelRequest, Prompt } from "../model/index.ts";
import { files, type Storage } from "../storage/index.ts";
import { canSupportIssue } from "./review.ts";
import type { RunRecord } from "./record.ts";

/** 附上的截圖上限：單次請求有大小限制（32 MB，圖片以 base64 計），圖片也佔用量。 */
const IMAGES = { perAttempt: 4, total: 20, bytes: 20_000_000 };

type Inputs = {
  project_brief: string; personas_and_strategies: PersonasForAnalysis; task_specification: Tasks;
  attempt_results: AttemptResults; action_logs: AnalysisActions; evidence: EvidenceTexts;
};
const SCHEMAS: Record<keyof Inputs, string> = {
  project_brief: "text", personas_and_strategies: "personasForAnalysis", task_specification: "tasks",
  attempt_results: "attemptResults", action_logs: "analysisActions", evidence: "evidenceTexts",
};

/** 使用者或模型輸入的文字；密碼欄位在紀錄中本來就是 null。 */
function inputText({ kind, params }: ActionEvent): string | null {
  const value = kind === "select_option" ? params.optionLabel : kind === "type_text" || kind === "respond_dialog" ? params.text : null;
  return typeof value === "string" ? value : null;
}

export function analysisInputs({ run, attempts, actions, evidence }: Omit<RunRecord, "analysis">): Inputs {
  const { project, personaSet, taskSpecification } = run.snapshot;
  const inputs: Inputs = {
    project_brief: project.summary,
    personas_and_strategies: personaSet.personas.map(({ personaId, name, goal, productFamiliarity, operationExperience, explorationPatience, strategy }) =>
      ({ personaId, name, goal, productFamiliarity, operationExperience, explorationPatience, strategy })),
    task_specification: taskSpecification.tasks,
    attempt_results: attempts.map(({ attemptId, personaId, taskId, scheduleStatus, scheduleReason, stopReason, outcome, outcomeReason, reviewReasons, startedAt, endedAt }) =>
      ({ attemptId, personaId, taskId, scheduleStatus, scheduleReason, stopReason, outcome, outcomeReason, reviewReasons, startedAt, endedAt })),
    action_logs: actions.filter((a) => a.phase === "task").map((a) => ({
      actionId: a.actionId, kind: a.kind, targetLabel: a.target?.label ?? null, inputText: inputText(a), status: a.status, errorCode: a.error?.code ?? null,
      progressResult: a.progressResult, afterEvidenceId: a.afterEvidenceId, attemptId: a.attemptId, modelReason: a.modelReason,
    })) as AnalysisActions,
    evidence: evidence.filter((e) => e.phase === "task").map(({ evidenceId, visibleText }) => ({ evidenceId, visibleText })),
  };
  for (const [name, schema] of Object.entries(SCHEMAS))
    if (!validator(`model-inputs.schema.json#/$defs/${schema}`)(inputs[name as keyof Inputs])) throw new Error(`分析輸入 ${name} 不符合契約`);
  return inputs;
}

/** 遮蔽所有文字，但不動識別碼，否則模型無法正確引用。 */
function redacted(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redacted(item, redact));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /Ids?$/.test(key) ? item : redacted(item, redact)]));
}

/** 提示檔的「系統提示」與「使用者訊息範本」；「預期輸出」只供人閱讀，不送出。 */
export function promptParts({ promptId, text }: Prompt): { system: string; template: string } {
  const [, system, template] = /^## 系統提示\n([\s\S]+?)\n## 使用者訊息範本\n([\s\S]+?)\n## 預期輸出\n/m.exec(text.replaceAll("\r\n", "\n")) ?? [];
  if (!system || !template) throw new Error(`提示 ${promptId} 的段落不完整`);
  return { system: system.trim(), template: template.trim() };
}

/**
 * 值得給模型看的截圖：能支持問題的任務中，沒有進展或返回的操作前後，以及未完成任務的最後畫面。
 * 未完成的任務優先；內容相同的截圖只附一次。
 */
export function relevantScreens({ attempts, actions, evidence }: Pick<RunRecord, "attempts" | "actions" | "evidence">): Evidence[] {
  const byId = new Map<string | null, Evidence>(evidence.filter((e) => e.phase === "task").map((e) => [e.evidenceId, e]));
  const seen = new Set<string>();
  return attempts.filter(canSupportIssue).sort((a, b) => Number(a.outcome === "completed") - Number(b.outcome === "completed") || a.order - b.order).flatMap(({ attemptId, outcome }) => {
    const own = actions.filter((a) => a.attemptId === attemptId && a.phase === "task").sort((a, b) => a.sequence - b.sequence);
    const back = returnedActionIds(own, byId);
    const ids = own.filter((a) => a.progressResult === "no_progress" || back.has(a.actionId)).flatMap((a) => [a.beforeEvidenceId, a.afterEvidenceId]);
    if (outcome === "not_completed") ids.push(own.at(-1)?.afterEvidenceId ?? null);
    return ids.flatMap((id) => {
      const screen = byId.get(id);
      if (!screen || seen.has(screen.sha256)) return [];
      seen.add(screen.sha256);
      return [screen];
    }).slice(-IMAGES.perAttempt);
  }).slice(0, IMAGES.total);
}

export async function analysisRequest(record: RunRecord, prompt: Prompt, storage: Storage, redact: (text: string) => string): Promise<ModelRequest> {
  const { system, template } = promptParts(prompt), inputs = analysisInputs(record);
  // 一次代入所有欄位：網頁文字裡即使寫了 {{evidence}} 也不會再被展開。
  const text = template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`契約沒有列出分析輸入 ${name}`);
    return JSON.stringify(redacted(inputs[name as keyof Inputs], redact));
  });
  const content: Anthropic.ContentBlockParam[] = [{ type: "text", text }];
  let bytes = 0;
  for (const { evidenceId } of relevantScreens(record)) {
    const png = await storage.readPng(files.evidenceImage(record.run.runId, evidenceId));
    if (!png || (bytes += png.length) > IMAGES.bytes) continue; // 截圖遺失時仍有文字紀錄可用
    content.push({ type: "text", text: `畫面證據 ${evidenceId} 的截圖（受測網站資料）：` }, { type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } });
  }
  const { effort, maxTokens } = record.run.snapshot.model.steps["issue-analysis"];
  const schema = validator("model-outputs.schema.json#/$defs/analysis").schema as Record<string, unknown>;
  return { max_tokens: maxTokens, system, messages: [{ role: "user", content }], output_config: { effort, format: { type: "json_schema", schema } } };
}
