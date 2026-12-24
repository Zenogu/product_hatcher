// 實測程式的完整流程、費用計算與中止。只連本機假伺服器，不會產生費用。
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { createModel } from "../../../src/server/model/index.ts";
import { distance, toolInputValid, TOOLS } from "../checks.ts";
import { createMeter } from "../meter.ts";
import { captureScreens, type Screens } from "../pages.ts";
import { actualUsd, bound, usd, worstUsd } from "../pricing.ts";
import { parseMaxUsd, prepare, runLiveCheck, type RunOptions } from "../run.ts";
import { failed, ok, startFake, type Override } from "./claude.ts";

const KEY = "sk-ant-FAKE-LIVE-CHECK-0001", realFetch = globalThis.fetch;
let screens: Screens;
beforeAll(async () => { screens = await captureScreens(); });
afterEach(() => { expect(globalThis.fetch).toBe(realFetch); }); // 不論成功或失敗都要復原

async function setup(override?: Override) {
  const fake = await startFake(screens, override), outDir = mkdtempSync(join(tmpdir(), "uxt-live-")), printed: string[] = [];
  onTestFinished(() => { fake.close(); rmSync(outDir, { recursive: true, force: true }); });
  const run = (env: Record<string, string> = {}, more: Partial<RunOptions> = {}) =>
    runLiveCheck({ screens, baseURL: fake.url, outDir, print: (t) => printed.push(t), retryWaitMs: 1, env: { ANTHROPIC_API_KEY: KEY, UXT_ALLOW_PAID: "1", UXT_MAX_USD: "100", ...env }, ...more });
  const saved = () => ({ json: readFileSync(join(outDir, "result.json"), "utf8"), text: readFileSync(join(outDir, "summary.md"), "utf8") });
  return { fake, outDir, printed, run, saved };
}
const usage = (over: object = {}) => ({ input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, inference_geo: "global", ...over }) as any;

test("完整流程：兩個型號、全部項目、實際用量都在事前估計的上限內", async () => {
  const { fake, printed, run, saved } = await setup(), report = await run();
  expect(report).toMatchObject({ status: "completed", stopReason: null });
  expect(fake.requests).toHaveLength(report.plan.calls);
  expect(printed[0]).toContain(`合計 ${report.plan.calls} 次呼叫，最高 ${usd(report.plan.worstUsd)}`);
  expect(report.models.map((m) => m.model)).toEqual(["claude-opus-5-6", "claude-sonnet-5-6"]);
  for (const m of report.models) {
    expect(m.notRun).toEqual([]);
    expect(m.findings.filter((f) => f.result === "fail")).toEqual([]);
    expect(m.findings.filter((f) => f.check === "coordinates")).toHaveLength(9);
    expect(m.findings.find((f) => f.id === "library.p1")!.detail).toContain("距正中央 5 px");
    expect(m.turns).toHaveLength(30);
    expect(m.turns.filter((t) => !t.followed || !t.inputValid)).toEqual([]);
    expect(new Set(m.turns.map((t) => t.tool)).size).toBe(TOOLS.length);
  }
  // 送出前的最壞情況加總，不會超過事前公布的最高費用。
  expect(report.calls.reduce((n, c) => n + c.worstUsd, 0)).toBeLessThanOrEqual(report.plan.worstUsd);
  expect(report.chargedUsd).toBeCloseTo(report.calls.reduce((n, c) => n + c.costUsd!, 0), 10);
  const { json, text } = saved();
  expect(JSON.parse(json)).toEqual(JSON.parse(JSON.stringify(report)));
  for (const line of ["全部項目都已執行", "快取 | 有命中", "128 MB", "10 種工具"]) expect(text).toContain(line);
  expect(json + text + printed.join()).not.toContain(KEY);
  expect(fake.requests.every((r) => r.authorization?.includes(KEY))).toBe(true);
});

test("請求內容符合候選設定，對話只往後加", async () => {
  const { fake, run } = await setup();
  await run();
  const own = fake.requests.map((r) => r.body).filter((b) => b.model === "claude-opus-5-6"), chat = own.filter((b) => b.tools);
  for (const body of own) {
    for (const key of ["temperature", "top_p", "top_k", "thinking"]) expect(body).not.toHaveProperty(key);
    expect(["medium", "high"]).toContain(body.output_config.effort);
    const text = JSON.stringify(body);
    expect(text.includes("KQ7X")).toBe(false); // 示範站的隱藏標記不可送出
    // 只有問題分析的契約輸入（任務說明書）含有網址，其他請求都不可出現。
    if (!body.output_config.format?.schema.properties.issues) expect(text.includes("127.0.0.1")).toBe(false);
  }
  expect(own.filter((b) => b.output_config.format)).toHaveLength(11);
  for (const [i, body] of chat.entries()) {
    expect(body).toMatchObject({ tools: TOOLS, tool_choice: { type: "auto", disable_parallel_tool_use: true }, cache_control: { type: "ephemeral" }, max_tokens: 2000 });
    if (i) expect(body.messages.slice(0, -2)).toEqual(chat[i - 1].messages);
  }
  expect(TOOLS).toHaveLength(10);
  expect(TOOLS.every((t) => t.strict)).toBe(true);
  const result = chat[1].messages[2].content[0], assistant = chat[1].messages[1].content;
  expect(result).toMatchObject({ type: "tool_result", tool_use_id: assistant[1].id, content: [{ type: "text" }, { type: "image", transformations: { oversized_image: "error" } }] });
  expect(assistant[0]).toEqual({ type: "thinking", thinking: "", signature: "sig" });
});

test.each([
  ["沒有金鑰", { ANTHROPIC_API_KEY: " " }], ["沒有同意付費", { UXT_ALLOW_PAID: "true" }], ["沒有上限", { UXT_MAX_USD: "" }], ["上限是 0", { UXT_MAX_USD: "0" }], ["上限不是數字", { UXT_MAX_USD: "5 美元" }],
])("%s：先列出計畫，不送出也不建立結果", async (_, env) => {
  const { fake, outDir, printed, run } = await setup();
  await expect(run(env)).rejects.toThrow("沒有執行");
  expect(printed.join()).toContain("最高費用");
  expect(fake.requests).toHaveLength(0);
  expect(existsSync(join(outDir, "result.json"))).toBe(false);
});

test("沒有指定輸出方式時，計畫在送出第一次請求前就直接寫到標準輸出", async () => {
  const written: string[] = [], { fake, run } = await setup(() => { atFirst ??= written.join(""); return failed(400, "invalid_request_error", "x"); });
  let atFirst: string | null = null;
  const spy = vi.spyOn(process.stdout, "write").mockImplementation((text) => { written.push(String(text)); return true; });
  try { await run({}, { print: undefined }); } finally { spy.mockRestore(); }
  expect(fake.requests.length).toBeGreaterThan(0);
  expect(atFirst).toMatch(/合計 82 次呼叫，最高 US\$[\s\S]*這次的花費上限/);
});

test("放不下最壞情況就停止，已有結果保存，且任何時刻都沒有超過上限", async () => {
  const { fake, run, saved } = await setup(), report = await run({ UXT_MAX_USD: "0.8" });
  expect(report.status).toBe("incomplete");
  expect(report.stopReason).toContain("會超過上限 US$0.80");
  expect(fake.requests.length).toBeGreaterThan(2);
  expect(fake.requests.length).toBeLessThan(report.plan.calls);
  expect(report.chargedUsd).toBeLessThanOrEqual(0.8);
  expect(report.models.some((m) => m.findings.length > 0)).toBe(true);
  expect(report.models.every((m) => m.notRun.length > 0)).toBe(true);
  expect(saved().text).toContain("沒有全部完成");
  expect(JSON.parse(saved().json).calls).toHaveLength(fake.requests.length);
});

test("沒有收到用量時以最高費用計入，因此會更早停止", async () => {
  const { fake, run, saved } = await setup(() => failed(500, "api_error", "x")), report = await run({ UXT_MAX_USD: "1" });
  expect(report.stopReason).toContain("會超過上限");
  expect(report.calls.every((c) => c.costUsd === null)).toBe(true);
  expect(report.chargedUsd).toBeCloseTo(report.calls.reduce((n, c) => n + c.worstUsd, 0), 10);
  expect(report.chargedUsd).toBeLessThanOrEqual(1);
  expect(fake.requests).toHaveLength(report.calls.length);
  expect(saved().text).toContain("沒有收到用量");
});

test("暫時性失敗重送一次；格式被拒絕不重送，記下原因並繼續其他項目", async () => {
  const { fake, run, saved } = await setup(({ body }, index) => {
    if (index === 0) return failed(529, "overloaded_error", "busy");
    return body.output_config.format?.schema.properties.personas ? failed(400, "invalid_request_error", `Schema is too complex for compilation. ${KEY}`) : null;
  });
  const report = await run();
  expect(report).toMatchObject({ status: "incomplete", stopReason: null });
  expect(fake.requests).toHaveLength(report.plan.calls + 1);
  expect(report.calls.filter((c) => c.attempt === 2)).toHaveLength(1);
  for (const m of report.models) {
    expect(m.notRun).toHaveLength(1);
    expect(m.notRun[0]).toMatchObject({ label: "輸出格式：personaDraft", reason: expect.stringContaining("Schema is too complex") });
    expect(m.turns).toHaveLength(30);
  }
  expect(saved().json).not.toContain(KEY);
});

test("截斷與格式未通過不當成結果，但照用量計費", async () => {
  const { run } = await setup(({ body }) => (body.output_config.format ? ok([], body.output_config.format.schema.properties.answers ? "max_tokens" : "schema_enforcement_failed", usage()) : null));
  const report = await run(), [opus] = report.models;
  expect(opus!.findings).toEqual([]);
  expect(opus!.notRun.map((n) => n.reason).join()).toMatch(/max_tokens.*schema_enforcement_failed/);
  expect(report.calls.every((c) => c.costUsd !== null)).toBe(true);
});

test("模型沒照指示、給錯格式或平行呼叫都如實記錄", async () => {
  const { run } = await setup(({ body }) => {
    if (body.output_config.format) return ok([{ type: "text", text: "{" }], "end_turn", usage());
    if (body.messages.length === 1) return ok([{ type: "text", text: "好的" }], "end_turn", usage());
    if (body.messages.length === 3) return ok([{ type: "tool_use", id: "a", name: "click", input: { elementId: "e1" } }], "tool_use", usage());
    if (body.messages.length === 5) return ok(["a", "b"].map((id) => ({ type: "tool_use", id, name: "press_key", input: { key: "Enter", reason: "x" } })), "tool_use", usage());
    return null;
  });
  const report = await run(), { turns, findings, notRun } = report.models[0]!;
  expect(turns).toMatchObject([{ tool: null, followed: false, inputValid: false }, { tool: "click", inputValid: false, followed: false }, { toolCalls: 2 }]);
  expect(findings.every((f) => f.result === "fail" && f.detail.startsWith("回覆無法評分"))).toBe(true);
  expect(notRun).toMatchObject([{ reason: "模型一次呼叫了多個工具" }]);
});

test("中止時立刻停止、不再送出，並保存已有結果", async () => {
  const stop = new AbortController(), { fake, run, saved } = await setup((_, index) => { if (index < 6) return null; stop.abort(); return "hang"; });
  const report = await run({}, { signal: stop.signal });
  expect(report).toMatchObject({ status: "incomplete", stopReason: "使用者中止" });
  expect(JSON.parse(saved().json).models.flatMap((m: any) => m.findings).length).toBeGreaterThan(0);
  // 中止當下，另一個型號最多有一次已經送出的請求；之後不會再有。
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(fake.requests.length).toBeLessThanOrEqual(8);
});

test("實際用量高於估計就立刻停止", async () => {
  const { fake, run } = await setup(() => ok([{ type: "text", text: "{}" }], "end_turn", usage({ input_tokens: 500_000 })));
  expect((await run()).stopReason).toContain("超過事前估計");
  expect(fake.requests.length).toBeLessThanOrEqual(2);
});

test("沒有保留費用的請求與 SDK 自己的重試，都不會送到網路", async () => {
  const { fake } = await setup(() => failed(500, "api_error", "x", { "retry-after-ms": "1" }));
  const meter = createMeter({ baseURL: fake.url, maxUsd: 10, redact: (t) => t, onCall: () => {} });
  try {
    const model = createModel({ modelId: "claude-opus-5-6", baseURL: fake.url, secrets: { apiKey: async () => KEY } }), request = { max_tokens: 10, messages: [{ role: "user" as const, content: "x" }] };
    await expect(model.send(request, { maxRetries: 0 })).rejects.toThrow();
    expect(fake.requests).toHaveLength(0);
    const about = { model: "claude-opus-5-6" as const, check: "x", label: "x", attempt: 1 };
    expect((await meter.run(about, request, 0, () => model.send(request, { maxRetries: 2 }))).failure).not.toBeNull();
    expect(fake.requests).toHaveLength(1);
    // 實際內容與保留時不同，也要擋下，而且不計費。
    const before = meter.spent();
    await meter.run(about, request, 0, () => model.send({ ...request, max_tokens: 9999 }, { maxRetries: 0 }));
    expect(fake.requests).toHaveLength(1);
    expect(meter.spent()).toBe(before);
  } finally { meter.close(); }
});

test("費用算式：以手算結果核對", () => {
  expect(worstUsd("claude-opus-5-6", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo((5 + 20) * 1.1, 10);
  expect(worstUsd("claude-sonnet-5-6", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo((2.5 + 10) * 1.1, 10);
  const million = usage({ input_tokens: 1e6, output_tokens: 1e6, cache_creation_input_tokens: 2e6, cache_read_input_tokens: 1e6, cache_creation: { ephemeral_5m_input_tokens: 1e6, ephemeral_1h_input_tokens: 1e6 } });
  expect(actualUsd("claude-opus-5-6", million)).toBeCloseTo(4 + 20 + 5 + 8 + 0.2, 10);
  expect(actualUsd("claude-sonnet-5-6", { ...million, inference_geo: "us" })).toBeCloseTo((2 + 10 + 2.5 + 4 + 0.1) * 1.1, 10);
  expect(actualUsd("claude-opus-5-6", usage({ inference_geo: null }))).toBeCloseTo(((100 * 4 + 50 * 20) / 1e6) * 1.1, 12);
  expect([usd(0.80001), usd(0.00011), usd(5)]).toEqual(["US$0.81", "US$0.0002", "US$5.00"]);
  expect(parseMaxUsd(" 3.5 ")).toBe(3.5);
});

test("輸入上限包含文字、截圖、先前輸出與附加內容", () => {
  const text = { max_tokens: 100, messages: [{ role: "user" as const, content: "字".repeat(1000) }] }, plain = bound(text);
  expect(plain.inputTokens).toBeGreaterThan(3000 + 2000);
  expect(bound({ ...text, messages: [...text.messages, { role: "assistant", content: "很長".repeat(500) }] }, 700).inputTokens).toBe(plain.inputTokens + 700 + 100);
  const { checks, plan } = prepare(screens), reading = bound(checks[0]!.request);
  expect(reading).toMatchObject({ images: 3, imageTokens: 3 * 46 * 29 });
  expect(reading.textBytes).toBeLessThan(10_000); // 圖片內容以尺寸計費，不重複算位元組
  expect(plan.worstUsd).toBeGreaterThan(plan.roughUsd);
});

test("評分工具", () => {
  expect([distance("圖書館", "圖書館"), distance("圖書館", "圓書館"), distance("", "三個字")]).toEqual([0, 1, 3]);
  expect(toolInputValid("press_key", { key: "Enter", reason: "x" })).toBe(true);
  expect(toolInputValid("press_key", { key: "F5", reason: "x" })).toBe(false);
  expect(toolInputValid("unknown", {})).toBe(false);
});
