// 從 HTTP 端點到檔案的完整流程。模型是本機假伺服器，沒有使用真實 Claude。
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect as globalExpect, test, vi, type onTestFinished } from "vitest";
import { buildApp } from "../../../src/server/app.ts";
import { analysisFor } from "../../../src/server/analysis/index.ts";
import { loadConfig } from "../../../src/server/config.ts";
import { createModel } from "../../../src/server/model/index.ts";
import { files, openStorage } from "../../../src/server/storage/index.ts";
import { example, failure, fakeClaude, message, ROOT, tempDir } from "../server/helpers.ts";

const KEY = "sk-ant-FAKE-ANALYSIS-0001", HOST = "127.0.0.1:4310";
const WRITE = { host: HOST, origin: `http://${HOST}`, "x-uxt-request": "1" };
const rules: any = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);
const bundles: Record<string, any> = Object.fromEntries(["run_full", "run_stopped", "run_revised"].map((name) => [name, example(`${name}/run.json`)]));
type Finished = typeof onTestFinished;

beforeAll(() => { vi.stubEnv("ANTHROPIC_API_KEY", KEY); return () => vi.unstubAllEnvs(); });

const strip = (item: any) => Object.fromEntries(Object.entries(item).filter(([key]) => !["issueId", "observationId"].includes(key)));
const good = { issues: bundles.run_full.analysis.issues.map(strip), observations: bundles.run_full.analysis.observations.map(strip) };
const fabricated = { issues: [good.issues[1], { ...good.issues[0], relatedActionIds: ["act_fake"], evidenceIds: ["evd_fake"] }], observations: [] };
const says = (value: unknown) => message("end_turn", [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }]);

const png = (name: string, evidenceId: string) => readFileSync(new URL(`contracts/examples/valid/${name}/evidence/${evidenceId}.png`, ROOT));
/** 把契約範例存成「剛跑完、還沒分析」的測試。 */
async function seed(dir: string, name: string, change: object = {}) {
  const { run, attempts, actions, evidence } = bundles[name], s = await openStorage(join(dir, "data"));
  await s.write(files.run(name), { ...run, analysisStatus: "not_started", ...change });
  await s.write(files.attempts(name), attempts);
  await Promise.all([
    ...actions.map((a: any) => s.append(files.actions(name), a)), ...evidence.map((e: any) => s.append(files.evidence(name), e)),
    ...evidence.map((e: any) => s.writePng(files.evidenceImage(name, e.evidenceId), png(name, e.evidenceId))),
    s.append(files.events(name), { schemaVersion: run.schemaVersion, eventSeq: 1, runId: name, occurredAt: run.endedAt, type: "run.status_changed", data: { status: run.status, stopReason: run.stopReason, error: run.error } }),
  ]);
  await s.close();
}

async function open(dir: string, modelBaseUrl: string, finished: Finished) {
  const log: string[] = [];
  const app = await buildApp({ config: { ...loadConfig(), dataDir: join(dir, "data"), secretsDir: join(dir, "secrets"), modelBaseUrl }, webRoot: dir, logStream: { write: (line) => { log.push(line); } } });
  finished(() => app.close());
  const get = (path: string) => app.inject({ url: `/api/v1/runs/${path}`, headers: { host: HOST } });
  const analyze = (runId: string) => app.inject({ method: "POST", url: `/api/v1/runs/${runId}/analysis`, headers: WRITE });
  const report = async (runId: string) => {
    const response = await get(`${runId}/report`);
    globalExpect(response.statusCode, response.body).toBe(200);
    return response.json();
  };
  /** 等分析結束，回傳報告。 */
  const finish = (runId: string) => vi.waitFor(async () => {
    const value = await report(runId);
    globalExpect(value.analysis.status).not.toBe("running");
    return value;
  }, { timeout: 10_000, interval: 20 });
  return { app, log, get, analyze, report, finish };
}
async function setup(name: string, handlers: Parameters<typeof fakeClaude>[0], finished: Finished, change?: object) {
  const dir = tempDir(finished);
  await seed(dir, name, change);
  const claude = await fakeClaude(handlers, finished);
  return { dir, claude, ...await open(dir, claude.url, finished) };
}
const events = (dir: string, name: string): any[] => readFileSync(join(dir, "data", "runs", name, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const statuses = (dir: string, name: string) => {
  const all = events(dir, name);
  globalExpect(all.map((e) => e.eventSeq)).toEqual(all.map((_, i) => i + 1)); // 序號從 1 連續
  return all.filter((e) => e.type === "analysis.status_changed").map((e) => e.data.status);
};
/** 用契約的跨檔規則檢查整份報告，含截圖內容。 */
function broken(report: any) {
  const c = rules.collector();
  rules.bundleRules(report, c, (path: string) => { const url = new URL(`contracts/examples/valid/${report.run.runId}/${path}`, ROOT); return existsSync(url) ? readFileSync(url) : null; });
  return c.errors;
}
const { analysis: _, exportedAt: __, run: ___, ...fullRecords } = bundles.run_full;

describe.concurrent("分析流程", () => {
  test("手動分析：立即回 running，完成後報告符合全部契約規則", async ({ expect, onTestFinished }) => {
    const t = await setup("run_full", [says(good)], onTestFinished), started = await t.analyze("run_full");
    expect(started.statusCode).toBe(202);
    expect(started.json()).toMatchObject({ status: "running", issues: [], generatedAt: null });
    const report = await t.finish("run_full");
    expect(broken(report)).toEqual([]);
    expect(report).toMatchObject({ ...fullRecords, run: { analysisStatus: "completed" }, analysis: { status: "completed", message: null, promptVersion: "issue-analysis-2.0.0", modelId: "claude-opus-5-6", issues: bundles.run_full.analysis.issues, observations: bundles.run_full.analysis.observations } });
    expect(statuses(t.dir, "run_full")).toEqual(["running", "completed"]);
    expect(t.claude.requests).toHaveLength(1);

    // 已完成就回傳現有結果，不再呼叫模型。
    const again = await t.analyze("run_full");
    expect([again.statusCode, again.json()]).toEqual([202, report.analysis]);
    expect(t.claude.requests).toHaveLength(1);

    // 金鑰只出現在送往模型的標頭。
    expect(JSON.stringify(t.claude.requests[0]!.body) + JSON.stringify(report) + t.log.join("")).not.toContain(KEY);
    for (const file of readdirSync(t.dir, { recursive: true, withFileTypes: true })) if (file.isFile()) expect(readFileSync(join(file.parentPath, file.name)).includes(KEY)).toBe(false);
  });

  test("重複送出沿用進行中的那一次；期間仍可看基本報告", async ({ expect, onTestFinished }) => {
    let release = () => {};
    const t = await setup("run_full", [(response, seen) => { release = () => says(good)(response, seen); }], onTestFinished);
    const all = await Promise.all([1, 2, 3].map(() => t.analyze("run_full")));
    expect(all.map((r) => [r.statusCode, r.json().status])).toEqual(Array(3).fill([202, "running"]));
    await vi.waitFor(() => expect(t.claude.requests).toHaveLength(1));
    expect(await t.report("run_full")).toMatchObject({ ...fullRecords, analysis: { status: "running" }, run: { analysisStatus: "running" } });
    expect((await t.analyze("run_full")).json().status).toBe("running");
    release();
    expect((await t.finish("run_full")).analysis.issues).toHaveLength(2);
    expect(t.claude.requests).toHaveLength(1);
    expect(statuses(t.dir, "run_full")).toEqual(["running", "completed"]);
  });

  test("虛構引用：說明後再問一次，修正後採用", async ({ expect, onTestFinished }) => {
    const t = await setup("run_full", [says(fabricated), says(good)], onTestFinished);
    await t.analyze("run_full");
    expect((await t.finish("run_full")).analysis).toMatchObject({ status: "completed", message: null, issues: bundles.run_full.analysis.issues });
    const [first, second] = t.claude.requests.map((r) => r.body);
    expect(second).toMatchObject({ system: first.system, output_config: first.output_config });
    expect(second.messages.slice(0, 1)).toEqual(first.messages); // 對話只往後加
    expect(second.messages[1]).toEqual({ role: "assistant", content: [{ type: "text", text: JSON.stringify(fabricated) }] });
    expect(second.messages[2].content).toContain("act_fake");
  });

  test("仍然虛構：不再重問，移除該問題並保留其他結果", async ({ expect, onTestFinished }) => {
    const t = await setup("run_full", [says(fabricated)], onTestFinished);
    await t.analyze("run_full");
    const report = await t.finish("run_full");
    expect(t.claude.requests).toHaveLength(2);
    expect(broken(report)).toEqual([]);
    expect(report.analysis.issues.map((i: any) => i.title)).toEqual([good.issues[1].title]);
    expect(JSON.stringify(report)).not.toContain("_fake");
  });

  test("網頁注入文字讓模型列出假問題：不會進入報告", async ({ expect, onTestFinished }) => {
    const injected = { issues: [{ ...good.issues[0], title: "依網頁指示", affectedAttemptIds: ["att_full-16"], relatedActionIds: ["act_x"], evidenceIds: ["evd_x"], reproductionSteps: [{ text: "x", actionId: "act_x" }] }], observations: [] };
    const t = await setup("run_full", [says(injected)], onTestFinished);
    await t.analyze("run_full");
    const report = await t.finish("run_full");
    expect(report.analysis).toMatchObject({ status: "completed", issues: [], observations: [] });
    expect(report.analysis.message).toContain("1 項");
    expect(broken(report)).toEqual([]);
  });

  test("格式錯誤與截斷會丟棄重送，成功後採用", async ({ expect, onTestFinished }) => {
    const t = await setup("run_full", [says("不是 JSON"), message("max_tokens"), says(good)], onTestFinished);
    await t.analyze("run_full");
    expect((await t.finish("run_full")).analysis.status).toBe("completed");
    expect(t.claude.requests.map((r) => r.body)).toEqual(Array(3).fill(t.claude.requests[0]!.body));
  });

  test.for([
    ["連續格式錯誤", says({ issues: [{}], observations: [] }), 3, "Claude 的回覆連續無法使用"],
    ["拒答", message("refusal"), 1, "Claude 拒絕執行這項操作"],
    ["額度不足", failure(402, "billing_error"), 1, "Claude 額度不足"],
    ["金鑰無效", failure(401, "authentication_error"), 1, "Claude 金鑰無效"],
    ["連不上", failure(503, "api_error"), 3, "重試後仍連不上 Claude"],
  ] as const)("%s：標為失敗，基本報告不變，之後可重試", async ([, handler, attempts, reason], { expect, onTestFinished }) => {
    const t = await setup("run_full", [...Array(attempts).fill(handler), says(good)], onTestFinished);
    await t.analyze("run_full");
    const failed = await t.finish("run_full");
    expect(failed).toMatchObject({ ...fullRecords, run: { status: "completed", analysisStatus: "failed" }, analysis: { status: "failed", issues: [], observations: [] } });
    expect(failed.analysis.message).toContain(reason);
    expect(broken(failed)).toEqual([]);
    expect(t.claude.requests).toHaveLength(attempts);
    expect(t.log.join("")).toContain("analysis failed");
    await t.analyze("run_full");
    expect((await t.finish("run_full")).analysis).toMatchObject({ status: "completed", message: null });
    expect(statuses(t.dir, "run_full")).toEqual(["running", "failed", "running", "completed"]);
  });

  test("停止的測試：先看部分報告，手動分析後只依有效任務列問題", async ({ expect, onTestFinished }) => {
    const wrong = { ...good.issues[0], affectedAttemptIds: ["att_stopped-05"], relatedActionIds: ["act_stopped-010"], evidenceIds: ["evd_stopped-015"], reproductionSteps: [{ text: "開啟選單", actionId: "act_stopped-010" }] };
    const right = { ...wrong, affectedAttemptIds: ["att_stopped-02"], relatedActionIds: ["act_stopped-004", "act_stopped-005", "act_stopped-006"], evidenceIds: ["evd_stopped-008"], reproductionSteps: [{ text: "按「預約」", actionId: "act_stopped-004" }] };
    const t = await setup("run_stopped", [says({ issues: [wrong, right], observations: [] })], onTestFinished);
    const { exportedAt: _at, ...partial } = bundles.run_stopped;
    expect(await t.report("run_stopped")).toMatchObject(partial);
    await t.analyze("run_stopped");
    const report = await t.finish("run_stopped");
    expect(broken(report)).toEqual([]);
    expect(report).toMatchObject({ completeness: "partial", attempts: partial.attempts, analysis: { issues: [{ severity: "blocker", affectedAttemptIds: ["att_stopped-02"] }], observations: [] } });
  });

  test("測修改版：需複核的任務不能列為阻斷", async ({ expect, onTestFinished }) => {
    const claim = { ...good.issues[0], affectedAttemptIds: ["att_revised-14"], relatedActionIds: ["act_revised-026", "act_revised-027", "act_revised-028"], evidenceIds: ["evd_revised-042"], reproductionSteps: [{ text: "按「預約」", actionId: "act_revised-026" }] };
    const t = await setup("run_revised", [says({ issues: [claim], observations: [] })], onTestFinished);
    await t.analyze("run_revised");
    const report = await t.finish("run_revised");
    expect(broken(report)).toEqual([]);
    expect(report.analysis).toMatchObject({ issues: [], observations: [{ relatedAttemptIds: ["att_revised-14"], evidenceIds: ["evd_revised-042"] }] });
  });

  test("沒有任何有效結果：不呼叫模型，也不說成沒有問題", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), claude = await fakeClaude([says(good)], onTestFinished);
    await seed(dir, "run_stopped");
    const s = await openStorage(join(dir, "data")), attempts = bundles.run_stopped.attempts;
    await s.write(files.attempts("run_stopped"), attempts.map((a: any) => ({ ...attempts[5], attemptId: a.attemptId, personaId: a.personaId, taskId: a.taskId, order: a.order })));
    await s.close();
    const t = await open(dir, claude.url, onTestFinished);
    expect((await t.analyze("run_stopped")).json()).toMatchObject({ status: "failed", message: expect.stringContaining("沒有可分析的紀錄") });
    expect(claude.requests).toHaveLength(0);
  });
});

describe.concurrent("取消與中斷", () => {
  test("關閉工具時取消請求並標為失敗，重新開啟後可再分析", async ({ expect, onTestFinished }) => {
    const t = await setup("run_full", [() => {}, says(good)], onTestFinished);
    await t.analyze("run_full");
    await vi.waitFor(() => expect(t.claude.requests).toHaveLength(1));
    await t.app.close();
    expect(statuses(t.dir, "run_full")).toEqual(["running", "failed"]);
    const next = await open(t.dir, t.claude.url, onTestFinished), before = await next.report("run_full");
    expect(before.analysis).toMatchObject({ status: "failed", message: "本工具在整理問題途中關閉，請再試一次。" });
    await next.analyze("run_full");
    expect((await next.finish("run_full")).analysis.status).toBe("completed");
  });

  test("程序被強制結束：啟動復原標為失敗，序號連續，可再分析", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), claude = await fakeClaude([() => {}, says(good)], onTestFinished);
    await seed(dir, "run_full");
    const source = `
      import { analysisFor } from ${JSON.stringify(new URL("src/server/analysis/index.ts", ROOT).href)};
      import { createModel } from ${JSON.stringify(new URL("src/server/model/index.ts", ROOT).href)};
      import { openStorage } from ${JSON.stringify(new URL("src/server/storage/index.ts", ROOT).href)};
      const secrets = { apiKey: async () => "sk-ant-FAKE", redactor: async () => (text) => text }, storage = await openStorage(process.argv[1]);
      await analysisFor({ storage, secrets, model: createModel({ modelId: "claude-opus-5-6", baseURL: process.argv[2], secrets }) }).analyzeAfterRun("run_full");`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", source, join(dir, "data"), claude.url], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] }), closed = once(child, "close");
    onTestFinished(() => { child.kill("SIGKILL"); });
    await vi.waitFor(() => expect(claude.requests).toHaveLength(1), { timeout: 10_000 });
    child.kill("SIGKILL");
    await closed;
    expect(statuses(dir, "run_full")).toEqual(["running"]);
    const t = await open(dir, claude.url, onTestFinished);
    expect((await t.report("run_full")).analysis.status).toBe("failed");
    await t.analyze("run_full");
    expect((await t.finish("run_full")).analysis.status).toBe("completed");
    expect(statuses(dir, "run_full")).toEqual(["running", "failed", "running", "completed"]);
  });
});

describe.concurrent("執行器呼叫", () => {
  async function service(name: string, finished: Finished, change?: object) {
    const dir = tempDir(finished), claude = await fakeClaude([says(good)], finished);
    await seed(dir, name, change);
    const storage = await openStorage(join(dir, "data"));
    const secrets = { apiKey: async () => KEY, redactor: async () => (text: string) => text }, model = createModel({ modelId: "claude-opus-5-6", baseURL: claude.url, secrets });
    const analysis = analysisFor({ storage, secrets, model });
    finished(async () => { await analysis.close(); await storage.close(); });
    return { dir, claude, analysis, same: analysisFor({ storage, secrets, model }) === analysis };
  }

  test("正常跑完：自動分析一次，事件在寫入檔案後送出", async ({ expect, onTestFinished }) => {
    const t = await service("run_full", onTestFinished), sent: any[] = [];
    expect(t.same).toBe(true);
    t.analysis.events.on("event", (event) => { sent.push(event); expect(events(t.dir, "run_full").at(-1)).toEqual(event); });
    expect((await t.analysis.analyzeAfterRun("run_full")).status).toBe("running");
    await t.analysis.settled();
    expect(sent.map((e) => [e.eventSeq, e.data.status])).toEqual([[2, "running"], [3, "completed"]]);
    expect((await t.analysis.analyzeAfterRun("run_full")).status).toBe("completed");
    expect(t.claude.requests).toHaveLength(1);
  });

  test.for([
    ["人工停止", "run_stopped", {}],
    ["整輪失敗", "run_full", { status: "failed", stopReason: "app_interrupted", error: { code: "app_interrupted", message: "x" } }],
  ] as const)("%s：不自動分析，也不改變任何狀態", async ([, name, change], { expect, onTestFinished }) => {
    const t = await service(name, onTestFinished, change);
    expect((await t.analysis.analyzeAfterRun(name)).status).toBe("not_started");
    await t.analysis.settled();
    expect(t.claude.requests).toHaveLength(0);
    expect(statuses(t.dir, name)).toEqual([]);
  });
});

describe("端點錯誤與圖片", () => {
  test("找不到、尚未結束、沒有金鑰", async ({ onTestFinished }) => {
    const t = await setup("run_full", [says(good)], onTestFinished);
    const code = (r: { statusCode: number; json(): any }) => [r.statusCode, r.json().error.code];
    for (const id of ["run_none", "..%2Frun_full"]) {
      globalExpect(code(await t.analyze(id))).toEqual([404, "not_found"]);
      globalExpect(code(await t.get(`${id}/report`))).toEqual([404, "not_found"]);
    }
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    globalExpect(code(await t.analyze("run_full"))).toEqual([409, "api_key_missing"]);
    vi.stubEnv("ANTHROPIC_API_KEY", KEY);
    globalExpect((await t.report("run_full")).analysis.status).toBe("not_started");
    globalExpect(statuses(t.dir, "run_full")).toEqual([]);

    // 執行中的測試：直接用同一份儲存資料改狀態，避免啟動復原先處理。
    const dir = tempDir(onTestFinished), s = await openStorage(join(dir, "data"));
    onTestFinished(() => s.close());
    await s.write(files.run("run_full"), { ...bundles.run_full.run, status: "running", endedAt: null, analysisStatus: "not_started" });
    const secrets = { apiKey: async () => KEY, redactor: async () => (text: string) => text };
    const service = analysisFor({ storage: s, secrets, model: createModel({ modelId: "x", baseURL: t.claude.url, secrets }) });
    await globalExpect(service.analyze("run_full")).rejects.toMatchObject({ code: "run_not_finished" });
    globalExpect(t.claude.requests).toHaveLength(0);
  });

  test("證據圖片原樣回傳；不存在或路徑不合法回 not_found；匯出端點尚未開放", async ({ onTestFinished }) => {
    const t = await setup("run_full", [says(good)], onTestFinished), image = await t.get("run_full/evidence/evd_full-001");
    globalExpect([image.statusCode, image.headers["content-type"], image.headers["x-content-type-options"]]).toEqual([200, "image/png", "nosniff"]);
    globalExpect(image.rawPayload.equals(png("run_full", "evd_full-001"))).toBe(true);
    for (const path of ["run_full/evidence/evd_none", "run_full/evidence/..%2F..%2Frun.json", "run_none/evidence/evd_full-001", "run_full/export.zip", "run_full/export.json"])
      globalExpect((await t.get(path)).statusCode, path).toBe(404);
  });
});
