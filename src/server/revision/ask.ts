// 向 Claude 要修改計畫與檔案修改：只送契約列出的輸入，回覆通過檢查才採用。
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { validator } from "../../shared/contracts.ts";
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { ChangePlan } from "../../shared/generated/change.schema.d.ts";
import type { ChangePlan as PlanDraft, FileEdits } from "../../shared/generated/model-outputs.schema.d.ts";
import { ApiError } from "../errors.ts";
import { ModelError, type Model, type ModelRequest } from "../model/index.ts";
import type { PlanItem } from "./edits.ts";

type ChangePrompt = "static-change-plan" | "static-change-edits";
type Step = { promptId: string; output: string; effort: "high"; maxTokens: number; inputs: { name: string; schema: string }[] };
const read = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/${path}`, import.meta.url), "utf8"));
const steps: Step[] = read("model-tools/model-steps.v1.json").steps;
const outputs: Record<string, Record<string, unknown>> = read("schemas/model-outputs.schema.json").$defs;
/** 與 limits.maxInvalidModelOutputs 的預設值相同。 */
const MAX_INVALID_OUTPUTS: number = read("schemas/common.schema.json").$defs.limits.properties.maxInvalidModelOutputs.default;

function section(text: string, title: string): string {
  const body = text.replaceAll("\r\n", "\n").split(/^## /m).find((part) => part.startsWith(`${title}\n`));
  if (!body) throw new Error(`提示缺少「${title}」`);
  return body.slice(title.length).trim();
}

export function buildRequest(promptId: ChangePrompt, promptText: string, inputs: Record<string, unknown>, redact: (text: string) => string): ModelRequest {
  const step = steps.find((s) => s.promptId === promptId);
  if (!step) throw new Error(`契約沒有步驟 ${promptId}`);
  if (JSON.stringify(Object.keys(inputs).sort()) !== JSON.stringify(step.inputs.map((x) => x.name).sort())) throw new Error(`${promptId} 的輸入與契約不同`);
  for (const { name, schema } of step.inputs) if (!validator(schema)(inputs[name])) throw new Error(`${promptId} 的輸入 ${name} 不符合契約`);
  const text = section(promptText, "使用者訊息範本").replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!(name in inputs)) throw new Error(`提示要求契約沒有的輸入 ${name}`);
    return redact(JSON.stringify(inputs[name]));
  });
  return {
    max_tokens: step.maxTokens, system: section(promptText, "系統提示"),
    output_config: { effort: step.effort, format: { type: "json_schema", schema: outputs[step.output]! } },
    messages: [{ role: "user", content: [{ type: "text", text }] }],
  };
}

class Rejected extends Error {
  constructor(message: string) { super(message); this.name = "Rejected"; }
}
async function askOnce<T>(model: Pick<Model, "send">, request: ModelRequest, output: string, signal: AbortSignal): Promise<T> {
  const { message } = await model.send(request, { signal });
  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Rejected("回覆不是 JSON"); }
  if (!validator<T>(`model-outputs.schema.json#/$defs/${output}`)(value)) throw new Rejected("回覆不符合契約格式");
  return value as T;
}

type PlanContent = Pick<ChangePlan, "items" | "notPlanned">;
/** 問題與檔案都必須真的存在，每個問題恰好有一個去向（R19）；對不上就退回，不修補。 */
export function acceptPlan(draft: PlanDraft, issueIds: readonly string[], files: ReadonlySet<string>): PlanContent {
  const content = { items: draft.items.map((item) => ({ planItemId: `pit_${randomUUID()}`, included: true, ...item })), notPlanned: draft.notPlanned };
  const property = (name: string) => validator(`change.schema.json#/$defs/changePlan/properties/${name}`);
  if (!property("items")(content.items) || !property("notPlanned")(content.notPlanned)) throw new Rejected("內容不符合契約");
  if (content.items.some((item) => item.files.some((f) => !files.has(f)))) throw new Rejected("計畫列出沒有提供的檔案");
  const planned = new Set(content.items.flatMap((i) => i.issueIds)), skipped = content.notPlanned.map((x) => x.issueId);
  if ([...planned, ...skipped].some((id) => !issueIds.includes(id)) || new Set(skipped).size !== skipped.length) throw new Rejected("計畫引用不存在或重複的問題");
  if (issueIds.some((id) => planned.has(id) === skipped.includes(id))) throw new Rejected("每個問題必須恰好在一邊");
  return content as PlanContent;
}

/** 不合格的回覆丟棄後重送，達到上限就回 model_output_invalid。 */
export async function askForPlan(model: Pick<Model, "send">, request: ModelRequest, issueIds: readonly string[], files: ReadonlySet<string>, signal: AbortSignal): Promise<PlanContent> {
  let cause: unknown;
  for (let attempt = 1; attempt <= MAX_INVALID_OUTPUTS; attempt++) {
    try { return acceptPlan(await askOnce<PlanDraft>(model, request, "changePlan", signal), issueIds, files); }
    catch (error) {
      if (!(error instanceof Rejected) && !(error instanceof ModelError && error.reason === "model_output_invalid")) throw error;
      cause = error;
    }
  }
  throw new ApiError("model_output_invalid", { cause });
}

/** 只問一次（static-change.md「套用」）：不合格就讓這次修改失敗，由使用者決定要不要再試。 */
export async function askForEdits(model: Pick<Model, "send">, request: ModelRequest, signal: AbortSignal): Promise<FileEdits["edits"]> {
  try { return (await askOnce<FileEdits>(model, request, "fileEdits", signal)).edits; }
  catch (error) { throw error instanceof Rejected ? new ModelError("model_output_invalid") : error; }
}

export const issuesForPlan = (issues: Analysis["issues"]) =>
  issues.map(({ issueId, severity, title, observedFact, impact, possibleCause, recommendation }) => ({ issueId, severity, title, observedFact, impact, possibleCause, recommendation }));
export const itemsForEdits = (items: readonly PlanItem[]) =>
  items.map(({ planItemId, issueIds, purpose, files, approach, expectedEffect }) => ({ planItemId, issueIds, purpose, files, approach, expectedEffect }));
