// 提示檔 → 送給模型的文字。只放契約（model-steps.v1.json）列出的輸入，多一項或少一項都視為程式錯誤。
import type Anthropic from "@anthropic-ai/sdk";
import { validator } from "../../shared/contracts.ts";
import type { Prompt } from "../model/index.ts";
import { steps } from "./catalog.ts";

export type Redact = (text: string) => string;

/** 遮蔽所有文字，但不動識別碼，否則模型無法正確引用。 */
function redacted(value: unknown, redact: Redact): unknown {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map((item) => redacted(item, redact));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, /Ids?$/.test(key) ? item : redacted(item, redact)]));
}

function section(text: string, title: string): string {
  const body = text.replaceAll("\r\n", "\n").split(/^## /m).find((part) => part.startsWith(`${title}\n`));
  if (!body) throw new Error(`提示缺少「${title}」`);
  return body.slice(title.length).trim();
}

export function renderPrompt({ promptId, text }: Pick<Prompt, "promptId" | "text">, inputs: Record<string, unknown>, redact: Redact): { system: string; user: string } {
  const step = steps.find((s) => s.promptId === promptId);
  if (!step) throw new Error(`契約沒有步驟 ${promptId}`);
  if (JSON.stringify(Object.keys(inputs).sort()) !== JSON.stringify(step.inputs.map((x) => x.name).sort())) throw new Error(`${promptId} 的輸入與契約不同`);
  for (const { name, schema } of step.inputs) if (!validator(schema)(inputs[name])) throw new Error(`${promptId} 的輸入 ${name} 不符合契約`);
  // 一次代入所有欄位：網頁文字裡即使寫了 {{evidence}} 也不會再被展開。
  const fill = (title: string) => section(text, title).replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    if (!Object.hasOwn(inputs, name)) throw new Error(`提示要求契約沒有的輸入 ${name}`);
    return JSON.stringify(redacted(inputs[name], redact));
  });
  return { system: fill("系統提示"), user: fill("使用者訊息範本") };
}

/** 尺寸不對時直接回報錯誤，不讓截圖被默默縮小而使座標偏移。 */
export const image = (png: Buffer): Anthropic.ImageBlockParam =>
  ({ type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") }, transformations: { oversized_image: "error" } });
