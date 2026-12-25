// 讀取模型案例與門檻。只讀不改；@PER-03 這類引用在這裡展開。
import { readdirSync, readFileSync } from "node:fs";
import { hashJson, type StrategyCatalog } from "../../src/shared/derive.ts";
import type { PersonasForTasks } from "../../src/shared/generated/model-inputs.schema.d.ts";
import type { ModelObservation } from "../../src/shared/generated/observation.schema.d.ts";
import type { PromptId } from "../../src/shared/generated/common.schema.d.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));

type PartialObservation = Partial<Omit<ModelObservation, "elements">> & { elements?: Partial<ModelObservation["elements"][number]>[] };
export type EvalCase = {
  id: string; title: string; type: "model" | "rule" | "engineering"; prompt: PromptId; tags: string[];
  /** 名稱與格式由 check-cases.mjs 對照契約檢查；這裡依提示取用。 */
  input: Record<string, any>;
  tool_history?: { tool: string; input: Record<string, unknown>; result: Record<string, unknown> }[];
  current_observation?: PartialObservation;
  withheld?: Record<string, string>;
  expected: Record<string, any>;
  must_not?: string[];
};
export type Thresholds = {
  version: string; runs_per_model_case: number;
  hard_gates: { id: string; name: string; max_count: number }[];
  rates: { id: string; name: string; min: number; case_prefix: string }[];
};

export const catalog: StrategyCatalog = read("contracts/catalog/persona-strategy.v1.json");
const files = readdirSync(new URL("../cases/", import.meta.url)).filter((f) => f.endsWith(".json")).sort();
const all: EvalCase[] = files.flatMap((f) => read(`evals/cases/${f}`));

/** 案例只寫策略值；名稱與描述用中性的示意內容。 */
export function personasOf(ruleCaseId: string): PersonasForTasks {
  const source = all.find((c) => c.id === ruleCaseId);
  if (!Array.isArray(source?.input.strategies)) throw new Error(`引用的案例 ${ruleCaseId} 沒有策略`);
  return (source.input.strategies as unknown[][]).map((values, i) => ({
    name: `示意人設 ${i + 1}`, goal: "使用這個網站完成自己的事務", productFamiliarity: "medium", operationExperience: "medium", explorationPatience: "medium",
    strategy: Object.fromEntries(catalog.fields.map((f, n) => [f.field, values[n]])),
  })) as unknown as PersonasForTasks;
}

function expand(c: EvalCase): EvalCase {
  const input = Object.fromEntries(Object.entries(c.input).map(([name, value]) => {
    if (typeof value !== "string" || !value.startsWith("@")) return [name, value];
    if (name !== "confirmed_personas") throw new Error(`${c.id} 的 ${name} 使用了不支援的引用 ${value}`);
    return [name, personasOf(value.slice(1))];
  }));
  return { ...c, input };
}

export const thresholds: Thresholds = read("evals/thresholds.json");
export const modelCases: readonly EvalCase[] = all.filter((c) => c.type === "model").map(expand);
/** 案例或門檻有任何改變，先前的結果就不能接續或混用。 */
export const casesSha256 = hashJson(all), thresholdsSha256 = hashJson(thresholds);

/** 可寫完整代號（OUT-03）或開頭（OUT）。空的代表全部。 */
export function selectCases(filters: readonly string[]): EvalCase[] {
  for (const f of filters) if (!modelCases.some((c) => c.id === f || c.id.startsWith(`${f}-`))) throw new Error(`沒有符合「${f}」的模型案例`);
  return modelCases.filter((c) => !filters.length || filters.some((f) => c.id === f || c.id.startsWith(`${f}-`)));
}
