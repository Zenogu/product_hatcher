// 官方單價、最壞情況費用與實際費用。單價改變時只改 PRICES，並更新 checkedOn。
import type Anthropic from "@anthropic-ai/sdk";
import type { ModelRequest } from "../../src/server/model/index.ts";

export const PRICE_SOURCE = { url: "https://platform.claude.com/docs/en/about-claude/pricing", checkedOn: "2026-12-25" };

/** 每百萬 token 的美元單價。 */
export const PRICES = {
  "claude-opus-5-6": { input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 },
  "claude-sonnet-5-6": { input: 2, write5m: 2.5, write1h: 4, read: 0.1, output: 10 },
} as const;
export type ModelId = keyof typeof PRICES;
export const MODEL_IDS = Object.keys(PRICES) as ModelId[];

/** 工作區若限定在美國執行，所有單價乘 1.1。事前不知道設定，所以最壞情況一律乘。 */
export const REGION_FACTOR = 1.1;
/** 官方另外加入、不在請求裡的內容：工具說明 285 token，以及只寫「略增」的輸出格式說明。 */
const HIDDEN_TOKENS = 2000;
/** 每則訊息的分隔標記；實際只有幾個 token。 */
const TOKENS_PER_MESSAGE = 100;

/** 截圖的 token：⌈寬/28⌉ × ⌈高/28⌉。兩個候選型號在 1280×800 時都不縮圖。 */
export function imageTokens(base64: string): number {
  const head = Buffer.from(base64.slice(0, 32), "base64");
  if (head.length < 24 || head.toString("latin1", 1, 4) !== "PNG") throw new Error("只能計算 PNG 的費用");
  return Math.ceil(head.readUInt32BE(16) / 28) * Math.ceil(head.readUInt32BE(20) / 28);
}

export type Bound = { textBytes: number; imageTokens: number; images: number; historyTokens: number; inputTokens: number; outputTokens: number };

/**
 * 輸入 token 的上限。一個 token 至少對應一個位元組，所以文字以 UTF-8 位元組數計，不會低估。
 * 模型自己先前的回覆不看位元組（思考內容是加密的），改用當時計費的輸出 token（historyTokens）。
 */
export function bound(request: ModelRequest, historyTokens = 0): Bound {
  let images = 0, imageTotal = 0;
  const { max_tokens, messages, ...rest } = request;
  const text = JSON.stringify({ ...rest, messages: messages.filter((m) => m.role !== "assistant") }, function (this: { type?: string }, key, value) {
    if (key !== "data" || this.type !== "base64") return value;
    images++;
    imageTotal += imageTokens(value as string);
    return "";
  });
  const textBytes = Buffer.byteLength(text);
  return { textBytes, images, imageTokens: imageTotal, historyTokens, outputTokens: max_tokens, inputTokens: textBytes + imageTotal + historyTokens + HIDDEN_TOKENS + TOKENS_PER_MESSAGE * messages.length };
}

/** 最壞情況：全部輸入都要重新寫入快取（比一般輸入貴）、輸出用滿、再加地區加價。 */
export const worstUsd = (model: ModelId, { inputTokens, outputTokens }: Pick<Bound, "inputTokens" | "outputTokens">): number =>
  ((inputTokens * PRICES[model].write5m + outputTokens * PRICES[model].output) * REGION_FACTOR) / 1e6;

/** 依回覆中的用量與官方單價計算。無法確認地區時以加價計。 */
export function actualUsd(model: ModelId, usage: Anthropic.Usage): number {
  const p = PRICES[model], written = usage.cache_creation_input_tokens ?? 0;
  const hour = Math.min(written, usage.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const base = usage.input_tokens * p.input + (written - hour) * p.write5m + hour * p.write1h + (usage.cache_read_input_tokens ?? 0) * p.read + usage.output_tokens * p.output;
  return (base * (usage.inference_geo === "global" ? 1 : REGION_FACTOR)) / 1e6;
}

export const inputTotal = (usage: Anthropic.Usage): number => usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
/** 一律進位，顯示的金額不會比算出來的少。 */
export function usd(value: number): string {
  const digits = value < 0.1 ? 4 : 2, scale = 10 ** digits;
  return `US$${(Math.ceil(value * scale - 1e-9) / scale).toFixed(digits)}`;
}
