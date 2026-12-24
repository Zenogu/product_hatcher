// API 錯誤的固定格式。代碼、狀態碼與文案一律取自契約目錄，不在程式裡另寫。
import { readFileSync } from "node:fs";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import type { ApiError as ApiErrorBody, Code } from "../shared/generated/error.schema.d.ts";

type CatalogEntry = { code: Code; httpStatus: number; retryable: boolean; message: string };
type Details = ApiErrorBody["error"]["details"];

const catalog: { errors: CatalogEntry[] } = JSON.parse(readFileSync(new URL("../../contracts/catalog/error-codes.v1.json", import.meta.url), "utf8"));
const byCode = new Map(catalog.errors.map((e) => [e.code, e]));

/** 路由丟出這個錯誤，就會變成契約規定的回應。 */
export class ApiError extends Error {
  readonly code: Code;
  readonly details: Details;
  readonly entryCandidates: string[] | undefined;
  constructor(code: Code, options: { details?: Details; entryCandidates?: string[]; cause?: unknown } = {}) {
    super(code, { cause: options.cause });
    this.name = "ApiError";
    this.code = code;
    this.details = options.details ?? [];
    this.entryCandidates = options.entryCandidates;
  }
}

function toApiError(error: FastifyError | ApiError): ApiError {
  if (error instanceof ApiError) return error;
  if (error.validation) {
    const details = error.validation.slice(0, 50).map(({ instancePath, keyword, params }) =>
      keyword === "required" ? { path: `${instancePath}/${params.missingProperty}`, message: "缺少必填欄位。" }
      : keyword === "additionalProperties" ? { path: instancePath, message: "含有不認得的欄位。" }
      : { path: instancePath, message: "內容不符合格式。" });
    return new ApiError("validation_failed", { details });
  }
  // JSON 壞掉、內容太大、格式不支援等，都是請求本身的問題。
  if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) return new ApiError("validation_failed");
  return new ApiError("internal_error");
}

/** 寫進日誌的錯誤：只留名稱、代碼與程式位置，因為原始訊息可能含使用者輸入或金鑰。 */
export function safeError(error: Error & { code?: unknown; reason?: unknown; status?: unknown; claudeRequestId?: unknown }): { type: string; message: string; stack: string } {
  const { name, message, stack = "", code, reason, status, claudeRequestId, cause } = error, at = stack.indexOf(message);
  // stack 開頭會重複整段訊息（可能有多行），找不到訊息時就整段不記。
  const frames = at < 0 ? [] : stack.slice(at + message.length).split("\n").filter((line) => /^\s+at /.test(line)).slice(0, 8);
  const safe = (value: unknown) => (typeof value === "number" || (typeof value === "string" && /^[\w-]{1,80}$/.test(value)) ? value : undefined);
  return {
    type: name, message: "(omitted)", stack: frames.join("\n"),
    ...{ code: safe(code), reason: safe(reason), status: safe(status), claudeRequestId: safe(claudeRequestId), cause: cause instanceof Error ? safeError(cause) : undefined },
  };
}

export function sendError(error: FastifyError | ApiError, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  const { code, details, entryCandidates } = toApiError(error);
  const entry = byCode.get(code);
  if (!entry) throw new Error(`契約沒有錯誤碼 ${code}`);
  if (entry.httpStatus >= 500) request.log.error({ code, err: error }, "request failed");
  else request.log.info({ code }, "request failed");
  const body: ApiErrorBody = { error: { code, message: entry.message, retryable: entry.retryable, requestId: request.id, details, ...(entryCandidates && { entryCandidates: entryCandidates as [string, string] }) } };
  return reply.status(entry.httpStatus).type("application/json; charset=utf-8").serializer(JSON.stringify).send(body);
}
