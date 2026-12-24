// 測試用的契約資料。每一筆都先通過 contracts/ 的格式驗證，格式不符測試會直接失敗。
import { readFileSync } from "node:fs";
import type { Credential, RunView, Settings } from "../../../src/shared/generated/api.schema.d.ts";
import type { ApiError, Code } from "../../../src/shared/generated/error.schema.d.ts";
import type { RunEvent } from "../../../src/shared/generated/run-event.schema.d.ts";
import { validator } from "../../../src/shared/contracts.ts";

/** 出現在每筆假資料裡，用來證明產品執行檔沒有混入測試資料。 */
export const FIXTURE_MARK = "契約測試假資料";

export function checked<T>(ref: string, data: unknown): T {
  const validate = validator(ref);
  if (!validate(data)) throw new Error(`測試資料不符合 ${ref}：${JSON.stringify(validate.errors)}`);
  return data as T;
}
const load = (path: string): unknown => JSON.parse(readFileSync(new URL(`../../../contracts/${path}`, import.meta.url), "utf8"));

const settings = (change: Partial<Settings>) => checked<Settings>("api.schema.json#/$defs/settings", { ...(load("examples/valid/api/settings.response.json") as Settings), ...change });
export const SETTINGS = {
  none: settings({}),
  saved: settings({ apiKeyConfigured: true, apiKeySource: "local_store" }),
  environment: settings({ apiKeyConfigured: true, apiKeySource: "environment", browserReady: false }),
};

export const credential = (id: string, label: string) => checked<Credential>("api.schema.json#/$defs/credential", { credentialRef: `cred_${id}`, label: `${label}（${FIXTURE_MARK}）` });

const catalog = (load("catalog/error-codes.v1.json") as { errors: { code: Code; httpStatus: number; retryable: boolean; message: string }[] }).errors;
export function contractError(code: Code, extra: { entryCandidates?: [string, string]; details?: { path: string; message: string }[] } = {}): { status: number; body: ApiError } {
  const { httpStatus, message, retryable } = catalog.find((entry) => entry.code === code)!;
  return { status: httpStatus, body: checked("error.schema.json", { error: { code, message, retryable, requestId: "req_test", details: [], ...extra } }) };
}

/** 契約範例裡一輪完整的進度事件，序號 1～8。 */
export const RUN_EVENTS = (load("examples/valid/events/stopped-run.json") as unknown[]).map((event) => checked<RunEvent>("run-event.schema.json", event));
/** 同一輪在第 seq 筆事件時的狀態。只用來測試補讀，統計數字不隨序號改變。 */
export function runViewAt(seq: number): RunView {
  const view = load("examples/valid/api/run-view.response.json") as RunView;
  const running = seq < RUN_EVENTS.length && { status: "running", stopReason: null, endedAt: null };
  return checked("api.schema.json#/$defs/runView", { ...view, run: { ...view.run, ...running }, lastEventSeq: seq });
}

type Endpoint = { id: string; method: string; path: string; status: number; request: string | null; response: string | null; errors: string[] };
const { endpoints, commonErrors } = load("api/endpoints.v1.json") as { endpoints: Endpoint[]; commonErrors: string[] };
export { commonErrors };
export const findEndpoint = (method: string, path: string) =>
  endpoints.find((e) => e.method === method && new RegExp(`^/api/v1${e.path.replace(/\{\w+\}/g, "[^/]+")}$`).test(path));
