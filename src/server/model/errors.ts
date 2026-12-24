// Claude 連線失敗的分類。依官方文件的狀態碼與 error_code：https://platform.claude.com/docs/en/api/errors
import Anthropic from "@anthropic-ai/sdk";
import type { Code } from "../../shared/generated/error.schema.d.ts";
import type { ExecutionErrorReason } from "../../shared/generated/common.schema.d.ts";
import { ApiError } from "../errors.ts";

export type ModelFailure = Extract<ExecutionErrorReason, `model_${string}`> | "cancelled";

const API_CODES: Record<ModelFailure, Code> = {
  model_auth_failed: "api_key_rejected",
  model_quota_exceeded: "model_quota_exceeded",
  model_unavailable: "model_unavailable",
  model_timeout: "model_unavailable",
  model_refused: "model_output_invalid",
  model_output_invalid: "model_output_invalid",
  model_context_exceeded: "model_output_invalid",
  cancelled: "model_unavailable",
};

/** reason 供執行器寫入任務結果；在路由中直接丟出，就是對應的 API 錯誤。不含官方訊息原文，因為可能引用請求內容。 */
export class ModelError extends ApiError {
  readonly reason: ModelFailure;
  readonly retryCount: number;
  readonly status: number | undefined;
  readonly claudeRequestId: string | undefined;
  constructor(reason: ModelFailure, options: { retryCount?: number; status?: number | undefined; claudeRequestId?: string | null | undefined; code?: Code } = {}) {
    super(options.code ?? API_CODES[reason]);
    this.name = "ModelError";
    this.reason = reason;
    this.retryCount = options.retryCount ?? 0;
    this.status = options.status;
    this.claudeRequestId = options.claudeRequestId ?? undefined;
  }
}

export const isSpendLimit = (errorCode: unknown): boolean => typeof errorCode === "string" && errorCode.endsWith("spend_limit_reached");

export function classify(error: unknown): ModelFailure {
  if (error instanceof Anthropic.APIUserAbortError) return "cancelled";
  if (error instanceof Anthropic.APIConnectionTimeoutError) return "model_timeout";
  if (error instanceof SyntaxError) return "model_output_invalid"; // 回覆不是 JSON
  if (!(error instanceof Anthropic.APIError)) return "model_unavailable";
  const { status, errorCode, type } = error;
  if (status === 504 || type === "timeout_error") return "model_timeout";
  if (status === 402 || isSpendLimit(errorCode)) return "model_quota_exceeded";
  if (status === 401 || status === 403 || status === 404) return "model_auth_failed"; // 404：金鑰沒有這個模型的權限
  if (status === 413) return "model_context_exceeded";
  if (status === 400) {
    // 這三種情況官方只給 400 invalid_request_error，沒有代碼，只能看訊息開頭。
    const message = error.apiMessage ?? "";
    if (/prompt is too long/i.test(message)) return "model_context_exceeded";
    if (/you have reached your specified|credit balance is too low/i.test(message)) return "model_quota_exceeded";
  }
  return "model_unavailable";
}
