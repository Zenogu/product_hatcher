// 操作決策的對話：只往後加，模型的回覆（含 thinking）原樣送回；格式錯誤的回覆不寫入歷史。
import type Anthropic from "@anthropic-ai/sdk";
import { validator } from "../../shared/contracts.ts";
import { strategyRuleTexts } from "../../shared/derive.ts";
import type { PersonaClaim } from "../../shared/generated/common.schema.d.ts";
import type { ToolResult } from "../../shared/generated/observation.schema.d.ts";
import type { Persona } from "../../shared/generated/persona-set.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import type { Task } from "../../shared/generated/task-specification.schema.d.ts";
import { planAction, type ToolCall } from "../browser/index.ts";
import type { ModelRequest, Prompt } from "../model/index.ts";
import { strategies, tools } from "./catalog.ts";
import { image, renderPrompt, type Redact } from "./prompt.ts";

export type Decision = { kind: "act"; call: ToolCall } | { kind: "look" } | { kind: "finish"; claim: PersonaClaim; explanation: string };
type Content = Anthropic.Message["content"];

const isClaim = validator<PersonaClaim>("common.schema.json#/$defs/personaClaim");
const NOT_RUN: ToolResult = { ok: false, actionStatus: null, errorCode: null, message: "一次只能做一個動作，這個沒有執行。", visibleChange: null, observation: null };
const LOGIN_HINT = "需要登入時可以使用已提供的測試帳號：在 type_text 用 credentialField 指定 username 或 password。";

/** 回覆 → 一個決定。沒有工具呼叫或參數不符合契約時回傳 null，視為格式錯誤。 */
export function readDecision(content: Content, credentialRef: string | null): Decision | null {
  const call = content.find((block) => block.type === "tool_use");
  if (!call) return null;
  const { name } = call, input = call.input as Record<string, unknown> | null;
  if (typeof input !== "object" || !input) return null;
  if (name === "wait_and_observe") return { kind: "look" };
  if (name === "finish_task") {
    const { claim, explanation } = input;
    return isClaim(claim) && typeof explanation === "string" && explanation.trim() ? { kind: "finish", claim, explanation: explanation.slice(0, 4000) } : null;
  }
  return planAction({ name, input }, credentialRef) ? { kind: "act", call: { name, input } } : null;
}

export function createTalk({ prompt, step, persona, task, credentialRef, redact }: {
  prompt: Prompt; step: Run["snapshot"]["model"]["steps"]["action-decision"]; persona: Persona; task: Task; credentialRef: string | null; redact: Redact;
}) {
  const { name, goal, productFamiliarity, operationExperience, explorationPatience } = persona;
  // 成功條件、次數上限、網址與停止標籤都不在這裡：模型不可看到。
  const { system, user } = renderPrompt(prompt, {
    persona_profile: { name, goal, productFamiliarity, operationExperience, explorationPatience },
    strategy_rules: strategyRuleTexts(persona.strategy, strategies),
    task_goal: task.goal,
    available_data: [...task.availableData, ...(credentialRef ? [LOGIN_HINT] : [])],
    allowed_scope: task.allowedScope.description,
    stop_boundaries: task.stopBoundaries.map((b) => b.description),
  }, redact);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: user }];
  return {
    request: (): ModelRequest => ({
      max_tokens: step.maxTokens, system, tools, tool_choice: { type: "auto", disable_parallel_tool_use: true }, output_config: { effort: step.effort },
      cache_control: { type: "ephemeral" }, // 由 API 自動標記快取位置，不必改動先前的訊息
      messages: [...messages],
    }),
    /** 收下一個有效的回覆與它的結果；兩則一起寫入，歷史不會停在一半。 */
    add(content: Content, result: ToolResult, screenshot: Buffer | null): void {
      const calls = content.filter((block) => block.type === "tool_use");
      messages.push({ role: "assistant", content }, {
        role: "user", content: calls.map(({ id }, i) => ({
          type: "tool_result" as const, tool_use_id: id,
          content: [{ type: "text" as const, text: JSON.stringify(i ? NOT_RUN : result) }, ...(!i && screenshot ? [image(screenshot)] : [])],
        })),
      });
    },
  };
}
