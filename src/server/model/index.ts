// Claude 連線：逾時、重試、取消、錯誤分類與停止原因檢查。各步驟的輸入、工具與輸出驗證由 T07 之後加入。
import Anthropic from "@anthropic-ai/sdk";
import { ApiError } from "../errors.ts";
import type { Secrets } from "../secrets/index.ts";
import { classify, isSpendLimit, ModelError } from "./errors.ts";
import { loadPrompts } from "./prompts.ts";

export { ModelError, type ModelFailure } from "./errors.ts";
export type { Prompt } from "./prompts.ts";

/** 模型固定用設定值，不自動改用其他模型，否則同一輪結果無法比較。 */
export type ModelRequest = Omit<Anthropic.MessageCreateParamsNonStreaming, "model" | "stream">;
export type ModelRequestOptions = {
  /** 停止測試時用來取消，等待重試期間也有效。 */
  signal?: AbortSignal;
  /** 每次嘗試的上限，對應 limits.modelRequestTimeoutMs。 */
  timeoutMs?: number;
  /** 對應 limits.maxModelRetries。 */
  maxRetries?: number;
};
export type ModelReply = { message: Anthropic.Message; retryCount: number };

/** 官方要求等待超過這個時間時不再等，直接回報無法使用。 */
const MAX_RETRY_WAIT_SECONDS = 60;

export type Model = ReturnType<typeof createModel>;

export function createModel({ modelId, baseURL, secrets, promptDir }: { modelId: string; baseURL: string; secrets: Pick<Secrets, "apiKey">; promptDir?: string }) {
  const prompts = loadPrompts(promptDir);

  async function call<T>(apiKey: string, options: ModelRequestOptions, send: (client: Anthropic, options: Anthropic.RequestOptions) => Promise<T>): Promise<{ value: T; retryCount: number }> {
    // 含換行或非 ASCII 的金鑰不能放進標頭，而且執行環境的錯誤訊息會印出整段內容，所以先擋下。
    if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new ModelError("model_auth_failed");
    let attempts = 0;
    const retryCount = () => Math.max(0, attempts - 1);
    // 明確指定位址並關閉 SDK 日誌，不受 ANTHROPIC_BASE_URL、ANTHROPIC_LOG 影響。
    const client = new Anthropic({ apiKey, baseURL, logLevel: "off" });
    try {
      const value = await send(client, {
        signal: options.signal, timeout: options.timeoutMs ?? 120_000, maxRetries: options.maxRetries ?? 2,
        middleware: [async (request, next, context) => {
          attempts++;
          const response = await next(request);
          if (response.status !== 429 && response.status < 500) return response;
          // 額度用完再試也沒用；等待過久則會讓使用者以為當掉。其餘重試規則沿用 SDK。
          const body = response.status === 429 ? await context.parse<{ error?: { details?: { error_code?: unknown } } } | string | null>(response).catch(() => null) : null;
          const exhausted = isSpendLimit(typeof body === "object" ? body?.error?.details?.error_code : null);
          const wait = response.headers.get("retry-after"), seconds = Number(wait);
          const delay = Number.isNaN(seconds) ? (Date.parse(wait ?? "") - Date.now()) / 1000 : seconds;
          if (!exhausted && !(delay > MAX_RETRY_WAIT_SECONDS)) return response;
          const headers = new Headers(response.headers);
          headers.set("x-should-retry", "false");
          return new Response(response.body, { status: response.status, headers });
        }],
      });
      return { value, retryCount: retryCount() };
    } catch (error) {
      const { status, requestID } = error instanceof Anthropic.APIError ? error : { status: undefined, requestID: undefined };
      throw new ModelError(options.signal?.aborted ? "cancelled" : classify(error), { retryCount: retryCount(), status, claudeRequestId: requestID });
    }
  }

  return {
    modelId,
    prompts,
    /**
     * 送出一次請求。只有 end_turn 與 tool_use 會回傳；拒答、截斷、格式未通過等一律丟出 ModelError。
     * 回傳的 message.content 要原樣放回對話，包含 thinking。
     */
    async send(request: ModelRequest, options: ModelRequestOptions = {}): Promise<ModelReply> {
      const apiKey = await secrets.apiKey();
      if (!apiKey) throw new ModelError("model_auth_failed", { code: "api_key_missing" });
      const { value: message, retryCount } = await call(apiKey, options, (client, o) => client.messages.create({ ...request, model: modelId }, o));
      const stop = message?.stop_reason;
      if ((stop === "end_turn" || stop === "tool_use") && Array.isArray(message.content)) return { message, retryCount };
      const reason = stop === "refusal" ? "model_refused" : stop === "model_context_window_exceeded" ? "model_context_exceeded" : "model_output_invalid";
      throw new ModelError(reason, { retryCount, status: 200, claudeRequestId: message?._request_id });
    },
    /** 用 Models API 檢查金鑰能否使用目前的模型，不產生模型內容。 */
    async verifyApiKey(apiKey: string): Promise<void> {
      try { await call(apiKey, { timeoutMs: 15_000, maxRetries: 1 }, (client, o) => client.models.retrieve(modelId, {}, o)); }
      catch (error) {
        const rejected = error instanceof ModelError && (error.reason === "model_auth_failed" || error.status === 400);
        throw rejected ? new ApiError("api_key_rejected") : new ApiError("model_unavailable", { cause: error });
      }
    },
  };
}
