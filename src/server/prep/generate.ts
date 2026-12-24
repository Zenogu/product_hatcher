// 向 Claude 要人設與任務草稿：只送契約列出的輸入，回覆通過契約與程式檢查才採用。
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { validator } from "../../shared/contracts.ts";
import type { PersonaDraft, TaskDraft } from "../../shared/generated/model-outputs.schema.d.ts";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { Persona, PersonaSet } from "../../shared/generated/persona-set.schema.d.ts";
import type { Task, TaskSpecification } from "../../shared/generated/task-specification.schema.d.ts";
import { ApiError } from "../errors.ts";
import { ModelError, type Model, type ModelRequest } from "../model/index.ts";
import { diversityCheck, taskProblems, type ReviewItem } from "./rules.ts";

type PrepPrompt = "persona-generation" | "task-specification";
type Step = { promptId: string; output: string; effort: "medium" | "high"; maxTokens: number; inputs: { name: string; schema: string }[] };

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/${path}`, import.meta.url), "utf8"));
const steps: Step[] = read("model-tools/model-steps.v1.json").steps;
const taskFields = read("schemas/task-specification.schema.json").$defs.task.properties;
const outputs: Record<string, Record<string, unknown>> = read("schemas/model-outputs.schema.json").$defs;
/** 與 limits.maxInvalidModelOutputs 的預設值相同。 */
export const MAX_INVALID_OUTPUTS: number = read("schemas/common.schema.json").$defs.limits.properties.maxInvalidModelOutputs.default;

function section(text: string, title: string): string {
  const body = text.replaceAll("\r\n", "\n").split(/^## /m).find((part) => part.startsWith(`${title}\n`));
  if (!body) throw new Error(`提示缺少「${title}」`);
  return body.slice(title.length).trim();
}

/** 組出請求。輸入的名稱與格式必須和 model-steps.v1.json 完全相同，多一項或少一項都視為程式錯誤。 */
export function buildRequest(promptId: PrepPrompt, promptText: string, inputs: Record<string, unknown>, screenshot: Buffer, redact: (text: string) => string): ModelRequest {
  const step = steps.find((s) => s.promptId === promptId);
  if (!step) throw new Error(`契約沒有步驟 ${promptId}`);
  if (JSON.stringify(Object.keys(inputs).sort()) !== JSON.stringify(step.inputs.map((x) => x.name).sort())) throw new Error(`${promptId} 的輸入與契約不同`);
  for (const { name, schema } of step.inputs) if (!validator(schema)(inputs[name])) throw new Error(`${promptId} 的輸入 ${name} 不符合契約`);
  const text = section(promptText, "使用者訊息範本").replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!(name in inputs)) throw new Error(`提示要求契約沒有的輸入 ${name}`);
    return redact(JSON.stringify(inputs[name]));
  });
  return {
    max_tokens: step.maxTokens,
    system: section(promptText, "系統提示"),
    output_config: { effort: step.effort, format: { type: "json_schema", schema: outputs[step.output]! } },
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: "image/png", data: screenshot.toString("base64") }, transformations: { oversized_image: "error" } },
      { type: "text", text },
    ] }],
  };
}

/** 回覆可以解讀但內容不合格。 */
export class DraftRejected extends Error {
  constructor(message: string) { super(message); this.name = "DraftRejected"; }
}

/**
 * 送出請求並解讀回覆。不合格的回覆丟棄後原樣重送，達到上限就回 model_output_invalid，不修補內容。
 * 拒答與內容過長再送一次也不會改變，所以立即結束；連線問題的重試由 model/ 負責。
 */
export async function askForDraft<Draft, Result>(model: Pick<Model, "send">, request: ModelRequest, output: string, accept: (draft: Draft, last: boolean) => Result, signal: AbortSignal): Promise<Result> {
  const valid = validator<Draft>(`model-outputs.schema.json#/$defs/${output}`);
  let cause: unknown;
  for (let attempt = 1; attempt <= MAX_INVALID_OUTPUTS; attempt++) {
    signal.throwIfAborted();
    try {
      const { message } = await model.send(request, { signal });
      const draft: unknown = JSON.parse(message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join(""));
      if (!valid(draft)) throw new DraftRejected("回覆不符合契約格式");
      return accept(draft, attempt === MAX_INVALID_OUTPUTS);
    } catch (error) {
      const invalid = error instanceof DraftRejected || error instanceof SyntaxError || (error instanceof ModelError && error.reason === "model_output_invalid");
      if (!invalid) throw error;
      cause = error;
    }
  }
  throw new ApiError("model_output_invalid", { cause });
}

const id = (prefix: string) => `${prefix}_${randomUUID()}`;
function conform<T>(schema: string, value: unknown): T {
  if (!validator(schema)(value)) throw new DraftRejected("內容不符合契約");
  return value as T;
}

/** 太相似時重新要一次；最後一次仍太相似就保留為草稿，由差異檢查擋下確認，讓使用者自己調整。 */
export function acceptPersonas(draft: PersonaDraft, last: boolean): Pick<PersonaSet, "personas" | "assumptions"> {
  const personas = conform<PersonaSet["personas"]>("persona-set.schema.json#/properties/personas", draft.personas.map((p) => ({ personaId: id("per"), ...p })));
  if (!last && !diversityCheck(personas).passed) throw new DraftRejected("六位太相似");
  return { personas, assumptions: conform<PersonaSet["assumptions"]>("persona-set.schema.json#/properties/assumptions", draft.assumptions) };
}

export type TaskDefaults = { startUrl: string; origins: string[]; credentialRef: string | null; port: number };

/** 起始頁、允許的網站、識別碼與次數上限由程式填入，其餘照模型的內容；對不上的編號不猜測，整份退回。 */
export function acceptTasks(draft: TaskDraft, { startUrl, origins, credentialRef, port }: TaskDefaults): { tasks: TaskSpecification["tasks"]; modelItems: ReviewItem[] } {
  const taskIds = draft.tasks.map(() => id("tsk"));
  const taskAt = (number: number, limit = taskIds.length): string => {
    const taskId = number <= limit ? taskIds[number - 1] : undefined;
    if (!taskId) throw new DraftRejected("任務編號不存在");
    return taskId;
  };
  const tasks = draft.tasks.map((t, i): Task => ({
    taskId: taskIds[i]!, name: t.name, goal: t.goal, personaScope: "all", availableData: t.availableData,
    startConditions: {
      startUrl, session: t.session, login: t.login, credentialRef: t.login === "logged_in" ? credentialRef : null,
      requiredData: t.requiredData, prerequisiteTaskIds: t.prerequisiteTaskNumbers.map((n) => taskAt(n, i)),
    },
    successCriteria: t.successCriteria.map((c) => {
      if (c.check === "url_contains") throw new DraftRejected("提示規定不可猜測網址");
      return { criterionId: id("crt"), ...c };
    }) as Task["successCriteria"],
    maxActions: taskFields.maxActions.default, noProgressLimit: taskFields.noProgressLimit.default,
    allowedScope: { origins: origins as Task["allowedScope"]["origins"], description: t.allowedScopeDescription },
    stopBoundaries: t.stopBoundaries.map((b) => ({ boundaryId: id("bnd"), ...b })) as Task["stopBoundaries"],
    missingConditionHandling: t.missingConditionHandling,
  }));
  const item = (kind: ReviewItem["kind"], taskNumber: number, message: string): ReviewItem => ({ reviewItemId: id("rvi"), kind, source: "model", taskId: taskAt(taskNumber), message });
  const modelItems = [
    ...draft.missingConditions.map((x) => item("missing_condition", x.taskNumber, `${x.condition}（需要你提供：${x.neededFromUser}）`)),
    ...draft.leakRisks.map((x) => item("leak_risk", x.taskNumber, x.text)),
  ];
  conform("task-specification.schema.json#/properties/tasks", tasks);
  // 保留空間給程式的提醒：每個任務最多三種。
  if (conform<ReviewItem[]>("task-specification.schema.json#/properties/reviewItems", modelItems).length > 50 - tasks.length * 3) throw new DraftRejected("提醒太多");
  if (taskProblems(tasks, { port, credentialRefs: credentialRef ? [credentialRef] : [] }).length) throw new DraftRejected("任務之間的關係不正確");
  return { tasks: tasks as TaskSpecification["tasks"], modelItems };
}

export const personasForTasks = (personas: readonly Persona[]) =>
  personas.map(({ name, goal, productFamiliarity, operationExperience, explorationPatience, strategy }) => ({ name, goal, productFamiliarity, operationExperience, explorationPatience, strategy }));

export const visibleLabels = (observation: ModelObservation): string[] => observation.elements.flatMap((e) => (e.visibleLabel?.trim() ? [e.visibleLabel] : []));
