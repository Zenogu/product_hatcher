// 付費呼叫的共用守門：三項條件、遮蔽、送出與重送。實測（tests/live）與語意評估（evals/tool）都只能用這一份。
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import { createModel, ModelError, type ModelRequest } from "../../src/server/model/index.ts";
import type { Call, Meter } from "./meter.ts";
import type { ModelId } from "./pricing.ts";

export const OFFICIAL_URL = "https://api.anthropic.com";
/** 只有暫時性的失敗才重送一次；重送同樣要先通過費用檢查。 */
const RETRIES = 1, TIMEOUT_MS = 120_000;
export const sdkVersion: string = JSON.parse(readFileSync(new URL("../../node_modules/@anthropic-ai/sdk/package.json", import.meta.url), "utf8")).version;

export function parseMaxUsd(value: string | undefined): number {
  const max = /^\d+(\.\d+)?$/.test(value?.trim() ?? "") ? Number(value) : NaN;
  if (!(max > 0)) throw new Error("沒有執行：必須設定 UXT_MAX_USD（美元，大於 0 的數字），作為這次的花費上限。");
  return max;
}

/** 金鑰、同意付費與花費上限三項齊全才放行。 */
export function paidAccess(env: Record<string, string | undefined>): { apiKey: string; maxUsd: number } {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey || env.UXT_ALLOW_PAID !== "1") throw new Error("沒有執行：必須同時有 ANTHROPIC_API_KEY 與 UXT_ALLOW_PAID=1。");
  return { apiKey, maxUsd: parseMaxUsd(env.UXT_MAX_USD) };
}

export const redactor = (apiKey: string) => (text: string): string => text.replaceAll(apiKey, "[已遮蔽]").replace(/sk-ant-[\w-]+/g, "[已遮蔽]");

/** vitest 由 AI 代理執行時會藏起 console.log，所以直接寫到標準輸出，確保送出前就看得到費用。 */
export const printNow = (text: string): void => { process.stdout.write(`${text}\n`); };

export type SenderOptions = { meter: Meter; modelId: ModelId; apiKey: string; baseURL: string; retryWaitMs: number; signal?: AbortSignal | undefined; onSettled: (call: Call) => void };

export function createSender({ meter, modelId, apiKey, baseURL, retryWaitMs, signal, onSettled }: SenderOptions) {
  const model = createModel({ modelId, baseURL, secrets: { apiKey: async () => apiKey } });
  return async (check: string, label: string, request: ModelRequest, history = 0): Promise<Anthropic.Message> => {
    for (let attempt = 1; ; attempt++) {
      // SDK 不自行重試，否則重試不會經過費用檢查。
      const { value, failure, call } = await meter.run({ model: modelId, check, label, attempt }, request, history, () => model.send(request, { maxRetries: 0, timeoutMs: TIMEOUT_MS, ...(signal && { signal }) }));
      onSettled(call);
      if (value) return value.message;
      const temporary = failure instanceof ModelError && (failure.reason === "model_unavailable" || failure.reason === "model_timeout") && (call.httpStatus === null || call.httpStatus === 429 || call.httpStatus >= 500);
      if (!temporary || attempt > RETRIES || meter.stopped()) throw failure;
      await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, Math.max(retryWaitMs, (call.retryAfterSeconds ?? 0) * 1000))));
    }
  };
}
