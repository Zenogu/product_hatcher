// 只連本機假伺服器，不連 Claude。
import { cpSync, appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect as globalExpect, test } from "vitest";
import { createModel, ModelError, type ModelRequest } from "../../../src/server/model/index.ts";
import { failure, fakeClaude, message, modelInfo, reply, ROOT, tempDir } from "./helpers.ts";

const KEY = "sk-ant-FAKE-MODEL-TEST-0001";
const PROMPT_IDS: string[] = JSON.parse(readFileSync(new URL("contracts/schemas/common.schema.json", ROOT), "utf8")).$defs.promptId.enum;
const request: ModelRequest = { max_tokens: 1024, system: "s", messages: [{ role: "user", content: "hi" }], output_config: { effort: "medium" } };
const connect = (baseURL: string, key: string | null = KEY) => createModel({ modelId: "claude-opus-5-6", baseURL, secrets: { apiKey: async () => key } });
async function fails(work: Promise<unknown>): Promise<ModelError> {
  const error = await work.then(() => null, (e: unknown) => e);
  globalExpect(error).toBeInstanceOf(ModelError);
  globalExpect(JSON.stringify(error) + String((error as Error).stack)).not.toContain(KEY);
  return error as ModelError;
}

describe.concurrent("Claude 連線", () => {
  test("送出指定的模型與金鑰，回覆內容原樣保留", async ({ expect, onTestFinished }) => {
    const content = [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "toolu_1", name: "click", input: {} }];
    const server = await fakeClaude([message("tool_use", content)], onTestFinished);
    const { message: got, retryCount } = await connect(server.url).send(request);
    expect(got.content).toEqual(content);
    expect(retryCount).toBe(0);
    expect(server.requests[0]).toMatchObject({ method: "POST", url: "/v1/messages", headers: { authorization: `Bearer ${KEY}` }, body: { ...request, model: "claude-opus-5-6" } });
  });

  test.for([[429, "rate_limit_error"], [500, "api_error"], [529, "overloaded_error"]] as const)("%i 會重試，成功後回報重試次數", async ([status, type], { expect, onTestFinished }) => {
    const server = await fakeClaude([failure(status, type), failure(status, type), message("end_turn")], onTestFinished);
    expect((await connect(server.url).send(request)).retryCount).toBe(2);
  });

  test("連線中斷會重試", async ({ expect, onTestFinished }) => {
    const server = await fakeClaude([(response) => { response.destroy(); }, message("end_turn")], onTestFinished);
    expect((await connect(server.url).send(request)).retryCount).toBe(1);
  });

  test.for([
    [429, "rate_limit_error", "x", undefined, 3, "model_unavailable", "model_unavailable"],
    [503, "api_error", "x", undefined, 3, "model_unavailable", "model_unavailable"],
    [504, "timeout_error", "x", undefined, 3, "model_timeout", "model_unavailable"],
    [429, "rate_limit_error", "x", "enforced_spend_limit_reached", 1, "model_quota_exceeded", "model_quota_exceeded"],
    [402, "billing_error", "x", undefined, 1, "model_quota_exceeded", "model_quota_exceeded"],
    [400, "invalid_request_error", "You have reached your specified API usage limits.", undefined, 1, "model_quota_exceeded", "model_quota_exceeded"],
    [401, "authentication_error", `invalid ${KEY}`, undefined, 1, "model_auth_failed", "api_key_rejected"],
    [403, "permission_error", "x", undefined, 1, "model_auth_failed", "api_key_rejected"],
    [400, "invalid_request_error", "prompt is too long", undefined, 1, "model_context_exceeded", "model_output_invalid"],
    [413, "request_too_large", "x", undefined, 1, "model_context_exceeded", "model_output_invalid"],
  ] as const)("%i %s（%s, %s）送出 %i 次後為 %s", async ([status, type, text, errorCode, attempts, reason, code], { expect, onTestFinished }) => {
    const server = await fakeClaude([failure(status, type, text, {}, errorCode)], onTestFinished);
    expect(await fails(connect(server.url).send(request))).toMatchObject({ reason, code, status, retryCount: attempts - 1, claudeRequestId: "req_fake" });
    expect(server.requests).toHaveLength(attempts);
  });

  test("要求等待過久時不等", async ({ expect, onTestFinished }) => {
    const server = await fakeClaude([reply(429, { type: "error", error: { type: "rate_limit_error", message: "x" } }, { "retry-after": "3600" })], onTestFinished);
    expect(await fails(connect(server.url).send(request))).toMatchObject({ reason: "model_unavailable", retryCount: 0 });
  });

  test("逾時會重試，仍逾時就回報", async ({ expect, onTestFinished }) => {
    const server = await fakeClaude([() => {}], onTestFinished);
    expect(await fails(connect(server.url).send(request, { timeoutMs: 1_000, maxRetries: 1 }))).toMatchObject({ reason: "model_timeout", retryCount: 1 });
    expect(server.requests).toHaveLength(2);
  });

  test("只送出開頭、內容一直沒完成，也算逾時", async ({ expect, onTestFinished }) => {
    const server = await fakeClaude([(response) => { response.writeHead(200, { "content-type": "application/json" }).write("{"); }], onTestFinished);
    expect(await fails(connect(server.url).send(request, { timeoutMs: 150, maxRetries: 0 }))).toMatchObject({ reason: "model_timeout" });
  });

  test.for([["等待回覆時", () => {}], ["等待重試時", failure(529, "overloaded_error", "x", { "retry-after-ms": "30000" })]] as const)("%s可立即取消，不再送出", async ([, handler], { expect, onTestFinished }) => {
    const server = await fakeClaude([handler], onTestFinished), stop = new AbortController();
    const sent = fails(connect(server.url).send(request, { signal: stop.signal }));
    await expect.poll(() => server.requests.length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const started = performance.now();
    stop.abort();
    expect((await sent).reason).toBe("cancelled");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(server.requests).toHaveLength(1);
  });

  test("送出前已取消就不送出", async ({ expect, onTestFinished }) => {
    const server = await fakeClaude([message("end_turn")], onTestFinished);
    expect((await fails(connect(server.url).send(request, { signal: AbortSignal.abort() }))).reason).toBe("cancelled");
    expect(server.requests).toHaveLength(0);
  });

  test.for([
    ["refusal", "model_refused"], ["max_tokens", "model_output_invalid"], ["schema_enforcement_failed", "model_output_invalid"], ["pause_turn", "model_output_invalid"],
    ["model_context_window_exceeded", "model_context_exceeded"], ["something_new", "model_output_invalid"],
  ])("停止原因 %s 不當成正常回覆", async ([stop, reason], { expect, onTestFinished }) => {
    const server = await fakeClaude([message(stop!)], onTestFinished);
    expect(await fails(connect(server.url).send(request))).toMatchObject({ reason, retryCount: 0 });
  });

  test("回覆不是預期格式", async ({ expect, onTestFinished }) => {
    for (const body of ["{oops", "[]", "null", { type: "message" }]) {
      const server = await fakeClaude([reply(200, body)], onTestFinished);
      expect((await fails(connect(server.url).send(request))).reason).toBe("model_output_invalid");
    }
  });

  test("沒有金鑰或金鑰無法放進標頭時不送出", async ({ expect, onTestFinished }) => {
    const server = await fakeClaude([message("end_turn")], onTestFinished);
    expect((await fails(connect(server.url, null).send(request))).code).toBe("api_key_missing");
    expect((await fails(connect(server.url, `${KEY}\nx: y`).send(request))).code).toBe("api_key_rejected");
    expect((await fails(connect(server.url, `${KEY}金鑰`).send(request))).code).toBe("api_key_rejected");
    expect(server.requests).toHaveLength(0);
  });

  test("檢查金鑰只用 Models API", async ({ expect, onTestFinished }) => {
    const ok = await fakeClaude([modelInfo], onTestFinished);
    await connect(ok.url).verifyApiKey(KEY);
    expect(ok.requests.map((r) => `${r.method} ${r.url}`)).toEqual(["GET /v1/models/claude-opus-5-6"]);
    for (const [status, code] of [[401, "api_key_rejected"], [403, "api_key_rejected"], [404, "api_key_rejected"], [500, "model_unavailable"], [429, "model_unavailable"]] as const) {
      const server = await fakeClaude([failure(status, "x")], onTestFinished);
      await expect(connect(server.url).verifyApiKey(KEY)).rejects.toMatchObject({ code });
    }
  });
});

describe("提示", () => {
  const secrets = { apiKey: async () => null }, base = { modelId: "m", baseURL: "http://127.0.0.1:9", secrets };
  test("載入契約列出的全部提示與版本", () => {
    const { prompts } = createModel(base);
    globalExpect([...prompts.keys()]).toEqual(PROMPT_IDS);
    globalExpect(prompts.get("static-change-plan")).toMatchObject({ promptVersion: "static-change-plan-2.1.0", sha256: globalExpect.stringMatching(/^[0-9a-f]{64}$/) });
    globalExpect(prompts.get("action-decision")!.text.length).toBeGreaterThan(100);
  });
  test("內容與雜湊不符時拒絕載入，並指出檔案", () => {
    const dir = tempDir();
    cpSync(fileURLToPath(new URL("prompts/", ROOT)), dir, { recursive: true });
    globalExpect(createModel({ ...base, promptDir: dir }).prompts.size).toBe(PROMPT_IDS.length);
    appendFileSync(`${dir}/action-decision.v2.md`, " ");
    globalExpect(() => createModel({ ...base, promptDir: dir })).toThrow("action-decision.v2.md");
  });
});
