// 契約中的列舉與說明文字，只讀一次；這裡不另外定義任何原因碼。
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { validator } from "../../shared/contracts.ts";
import type { OutcomeReasons, StrategyCatalog } from "../../shared/derive.ts";
import type { BlockedReason, ExecutionErrorReason } from "../../shared/generated/common.schema.d.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/${path}`, import.meta.url), "utf8"));
const listOf = <T>(name: string) => (validator(`common.schema.json#/$defs/${name}`).schema as { enum: T[] }).enum;

export const REASONS: OutcomeReasons = { blocked: listOf<BlockedReason>("blockedReason"), error: listOf<ExecutionErrorReason>("executionErrorReason") };
export const isBlocked = (reason: string): reason is BlockedReason => (REASONS.blocked as string[]).includes(reason);
export const isExecutionError = (reason: string): reason is ExecutionErrorReason => (REASONS.error as string[]).includes(reason);

const reasons = new Map((read("catalog/reason-codes.v1.json").reasons as { code: string; label: string; endsRun: boolean }[]).map((r) => [r.code, r]));
export const labelOf = (code: string): string => reasons.get(code)?.label ?? code;
/** 遇到就要結束整輪的原因：金鑰、額度、磁碟。 */
export const endsRun = (code: string): boolean => reasons.get(code)?.endsRun ?? false;

export const strategies: StrategyCatalog = read("catalog/persona-strategy.v1.json");
export const tools: Anthropic.ToolUnion[] = read("model-tools/tools.v1.json").tools.map((t: { definition: Anthropic.ToolUnion }) => t.definition);

type Step = { promptId: string; output: string; inputs: { name: string; schema: string }[] };
export const steps: Step[] = read("model-tools/model-steps.v1.json").steps;
