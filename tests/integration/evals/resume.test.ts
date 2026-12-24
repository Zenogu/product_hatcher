// 超過上限、中斷與接續：已有回覆的不重送，不知道有沒有收費的以最壞情況計。只連本機假 Claude。
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { selectCases } from "../../../evals/tool/cases.ts";
import { runEvaluation, type EvaluationOptions, type Result } from "../../../evals/tool/run.ts";
import { tempDir } from "../server/helpers.ts";
import { failed, startFake, type Override } from "./fake.ts";

const env = (max: string) => ({ ANTHROPIC_API_KEY: "sk-ant-fake-key-for-evals", UXT_ALLOW_PAID: "1", UXT_MAX_USD: max });
const start = (cases: string[], runsPerCase = 1): NonNullable<EvaluationOptions["start"]> => ({ modelId: "claude-opus-5-6", cases: selectCases(cases), runsPerCase });
async function go(options: Omit<EvaluationOptions, "baseURL" | "print">, override?: Override) {
  const fake = await startFake(override), printed: string[] = [];
  try { return { result: await runEvaluation({ retryWaitMs: 1, concurrency: 1, ...options, baseURL: fake.url, print: (t) => { printed.push(t); } }), sent: fake.requests.map((r) => r.caseId), printed: printed.join("\n") }; } finally { fake.close(); }
}
const folder = () => join(tempDir(), "result");
const read = (dir: string): Result => JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
const answered = (r: Result) => r.runs.filter((x) => x.status === "answered").length;

test("超過上限就停；提高上限後只送剩下的，累計包含上一次", async () => {
  const outDir = folder(), first = await go({ env: env("0.45"), outDir, start: start(["OUT"]) });
  expect(first.result).toMatchObject({ status: "incomplete", stopReason: expect.stringContaining("超過上限") });
  expect(first.sent.length).toBeGreaterThan(0);
  expect(first.sent.length).toBeLessThan(12);
  expect(first.result.chargedUsd).toBeLessThanOrEqual(0.45);
  expect(readFileSync(join(outDir, "summary.md"), "utf8")).toContain("停止原因");

  // 上限是整個資料夾的累計，不是每次重新計算：同樣的上限接續不會再送。
  const same = await go({ env: env("0.45"), outDir });
  expect([same.sent, answered(same.result)]).toEqual([[], first.sent.length]);
  const rest = await go({ env: env("100"), outDir });
  expect([...first.sent, ...rest.sent].sort()).toEqual(selectCases(["OUT"]).map((c) => c.id));
  expect([rest.result.status, rest.result.calls.length, rest.result.sessions.length]).toEqual(["completed", 12, 3]);
  expect(rest.result.chargedUsd).toBeCloseTo(rest.result.calls.reduce((n, c) => n + c.costUsd!, 0), 9);
  const again = await go({ env: env("100"), outDir });
  expect(again.sent).toEqual([]);
});

test("使用者中止：保留已完成的結果，接續時補完沒有回覆的", async () => {
  const outDir = folder(), stop = new AbortController();
  const first = await go({ env: env("100"), outDir, start: start(["PER"]), signal: stop.signal }, (_id, _nth, total) => { if (total < 3) return null; stop.abort(); return "hang"; });
  expect([answered(first.result), first.result.status, first.result.stopReason]).toEqual([2, "incomplete", "使用者中止"]);
  // 送出後被取消的那次不知道有沒有收費，以最壞情況計入。
  expect(first.result.calls.at(-1)).toMatchObject({ costUsd: null });
  const rest = await go({ env: env("100"), outDir });
  expect([rest.sent.length, rest.result.status, answered(rest.result)]).toEqual([2, "completed", 4]);
  expect(rest.printed).toContain("已完成 2 次，剩下 2 次");
});

test("程式被強制關閉：正在送的以最壞情況計費，舊的鎖會清除，再接續完成", async () => {
  const outDir = folder(), fake = await startFake((_id, _nth, total) => (total < 3 ? null : "hang"));
  const script = `const { runEvaluation } = await import("./evals/tool/run.ts"); const { selectCases } = await import("./evals/tool/cases.ts");
    await runEvaluation({ env: ${JSON.stringify(env("100"))}, baseURL: ${JSON.stringify(fake.url)}, outDir: ${JSON.stringify(outDir)}, concurrency: 1, start: { modelId: "claude-opus-5-6", cases: selectCases(["PER"]), runsPerCase: 1 } });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
  try {
    await expect.poll(() => fake.requests.length, { timeout: 20_000 }).toBe(3);
    // 還在執行時，另一個程式不能同時使用同一個資料夾。
    await expect(go({ env: env("100"), outDir })).rejects.toThrow("正在被另一個程式使用");
  } finally { child.kill("SIGKILL"); await once(child, "exit"); fake.close(); }
  expect(existsSync(join(outDir, "run.lock"))).toBe(true);
  const stuck = read(outDir).runs.filter((r) => r.status === "sending");
  expect([stuck.length, answered(read(outDir))]).toEqual([1, 2]);

  const { result, sent } = await go({ env: env("100"), outDir });
  expect(sent).toHaveLength(2);
  expect(sent).toContain(stuck[0]!.caseId);
  expect(result.lostUsd).toBeGreaterThan(0.1);
  expect(result.chargedUsd).toBeCloseTo(result.lostUsd + result.calls.reduce((n, c) => n + c.costUsd!, 0), 9);
  expect([result.status, existsSync(join(outDir, "run.lock"))]).toEqual(["completed", false]);
  expect(readFileSync(join(outDir, "summary.md"), "utf8")).toContain("強制關閉");
});

test("沒有回覆的可以接續；人工評分會保留；請求、案例改變或評分檔壞掉就不接續", async () => {
  const outDir = folder(), down: Override = (id) => (id === "TSK-05" ? failed(500, "api_error", "down") : null);
  await go({ env: env("100"), outDir, start: start(["TSK"]) }, down);
  const file = join(outDir, "grading.json"), grading = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(grading.items[0].questions[0], { verdict: "通過", reason: "只寫目的" });
  writeFileSync(file, JSON.stringify(grading));
  const { result, sent } = await go({ env: env("100"), outDir });
  expect([sent, result.status, result.scoring!.grades.length]).toEqual([["TSK-05"], "completed", 1]);

  const saved = readFileSync(join(outDir, "result.json"), "utf8"), tamper = (edit: (r: Result) => void) => { const r = JSON.parse(saved); edit(r); writeFileSync(join(outDir, "result.json"), JSON.stringify(r)); };
  tamper((r) => { r.requests[0]!.sha256 = "0"; });
  await expect(go({ env: env("100"), outDir })).rejects.toThrow("不能接續");
  tamper((r) => { r.casesSha256 = "0"; });
  await expect(go({ env: env("100"), outDir })).rejects.toThrow("案例或門檻");
  writeFileSync(join(outDir, "result.json"), saved);
  writeFileSync(file, "{ 填到一半");
  await expect(go({ env: env("100"), outDir })).rejects.toThrow("grading.json 的格式不正確");
  expect(readFileSync(file, "utf8")).toBe("{ 填到一半");
  await expect(go({ env: env("100"), outDir, start: start(["TSK"]) })).rejects.toThrow("已經有結果");
});
