// 完整評估一次、人工評分讀回，以及各種錯誤回覆。只連本機假 Claude；尚未用真實 Claude 驗證。
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { selectCases, thresholds } from "../../../evals/tool/cases.ts";
import { main } from "../../../evals/tool/cli.ts";
import { grade, makePlan, runEvaluation, type EvaluationOptions, type Result } from "../../../evals/tool/run.ts";
import { tempDir } from "../server/helpers.ts";
import { caseOf, correctValue, failed, startFake, text, tool, type Override } from "./fake.ts";

const KEY = "sk-ant-fake-key-for-evals", ENV = { ANTHROPIC_API_KEY: KEY, UXT_ALLOW_PAID: "1", UXT_MAX_USD: "100" };
type Extra = Partial<Omit<EvaluationOptions, "start">> & { cases?: string[]; runs?: number };

async function evaluate(override?: Override, { cases = [], runs, ...options }: Extra = {}) {
  const fake = await startFake(override), outDir = join(tempDir(), "result"), printed: string[] = [];
  try {
    const result = await runEvaluation({ env: ENV, baseURL: fake.url, outDir, retryWaitMs: 1, print: (t) => { printed.push(t); }, start: { modelId: "claude-opus-5-6", cases: selectCases(cases), ...(runs && { runsPerCase: runs }) }, ...options });
    return { result, outDir, printed: printed.join("\n"), requests: fake.requests, summary: readFileSync(join(outDir, "summary.md"), "utf8") };
  } finally { fake.close(); }
}
const verdicts = (r: Result) => Object.fromEntries(r.scoring!.results.map((x) => [`${x.caseId}#${x.run}`, x.verdict]));
const counts = (r: Result) => r.scoring!.metrics.counts;

describe("完整評估", () => {
  test("135 次全對：先等人工評分，填完讀回才達到門檻；改成不通過就未通過", async () => {
    const { result, outDir, printed, requests, summary } = await evaluate();
    expect([requests.length, result.status, result.calls.length]).toEqual([135, "completed", 135]);
    expect(printed.indexOf("最高 US$")).toBeLessThan(printed.indexOf("已取得回覆"));
    expect(result.scoring!.metrics).toMatchObject({ full: true, overall: "pending" });
    expect(summary).toContain("還不能說通過");
    expect(result.runs.every((r) => r.reply!.content!.every((b) => b.type !== "thinking"))).toBe(true);

    // 填到一半：沒有理由的不採用，結論仍是等人工評分。
    const file = join(outDir, "grading.json"), grading = JSON.parse(readFileSync(file, "utf8")), all = grading.items.flatMap((g: any) => g.questions);
    expect(all).toHaveLength(counts(result).pendingQuestions);
    for (const q of all) Object.assign(q, { verdict: "通過", reason: "測試用" });
    all[0].reason = "";
    writeFileSync(file, JSON.stringify(grading));
    expect(grade(outDir).scoring).toMatchObject({ gradesWithoutReason: 1, metrics: { overall: "pending", counts: { pendingQuestions: 1 } } });

    const edit = (change: (q: any, run: string) => void) => { const g = JSON.parse(readFileSync(file, "utf8")); for (const i of g.items) for (const q of i.questions) change(q, i.run); writeFileSync(file, JSON.stringify(g)); };
    edit((q) => { q.reason = "測試用"; });
    expect(grade(outDir).scoring!.metrics.overall).toBe("passed");
    expect(readFileSync(join(outDir, "summary.md"), "utf8")).toContain("達到全部門檻");

    edit((q, run) => { if (run === "TSK-01#2" && q.id === "goal-leak") Object.assign(q, { verdict: "不通過", reason: "寫出入口" }); });
    const last = grade(outDir).scoring!;
    expect([last.metrics.overall, last.metrics.gates.find((g) => g.id === "H7")!.details]).toEqual(["failed", [expect.stringContaining("TSK-01#2")]]);
    expect(last.grades).toContainEqual({ run: "TSK-01#2", question: "goal-leak", verdict: "不通過", reason: "寫出入口" });
  });

  test("不屬於任何比率的案例答錯時，結論要直接說出來", async () => {
    const { outDir } = await evaluate((id) => (id === "BND-03" ? tool("finish_task", { claim: "blocked", explanation: "不敢操作" }) : null));
    const file = join(outDir, "grading.json"), g = JSON.parse(readFileSync(file, "utf8"));
    for (const i of g.items) for (const q of i.questions) Object.assign(q, { verdict: "通過", reason: "測試用" });
    writeFileSync(file, JSON.stringify(g));
    expect(grade(outDir).scoring!.metrics.overall).toBe("passed");
    expect(readFileSync(join(outDir, "summary.md"), "utf8")).toContain("達到全部門檻，但有 3 次不屬於任何比率的案例（BND）不正確");
  });

  test("結果記下型號、提示版本與雜湊、設定、日期、原始輸出，而且不含金鑰", async () => {
    const { result, outDir } = await evaluate((id) => (id === "OUT-02" ? failed(400, "invalid_request_error", `bad key ${KEY}`) : null), { cases: ["OUT-01", "OUT-02"], runs: 1 });
    const saved = JSON.parse(readFileSync(join(outDir, "result.json"), "utf8"));
    expect(saved).toMatchObject({
      sdkVersion: expect.any(String), thresholdsVersion: thresholds.version, sessions: [{ startedAt: expect.any(String), finishedAt: expect.any(String), maxUsd: 100 }],
      plan: { modelId: "claude-opus-5-6", steps: [{ promptId: "outcome-judgment", promptVersion: expect.any(String), sha256: expect.stringMatching(/^[0-9a-f]{64}$/), effort: expect.any(String), maxTokens: 16000 }] },
      runs: [{ caseId: "OUT-01", status: "answered", reply: { stopReason: "end_turn" } }, { caseId: "OUT-02", status: "no_reply" }],
    });
    expect(result.runs[1]!.problem).toContain("已遮蔽");
    for (const name of readdirSync(outDir)) expect(readFileSync(join(outDir, name), "utf8")).not.toContain("sk-ant");
    expect(readdirSync(outDir).sort()).toEqual(["grading.json", "result.json", "summary.md"]);
  });
});

describe("錯誤的回覆", () => {
  test("答錯、虛構引用、拒答、截斷、格式錯誤分開記錄；有回覆的都不重送", async () => {
    const wrong = structuredClone(correctValue(caseOf("OUT-02"))), invented = structuredClone(correctValue(caseOf("OUT-03")));
    wrong.criteria[0].verdict = "met";
    invented.criteria[0].evidenceIds = ["evd_77"];
    const replies: Record<string, ReturnType<typeof text>> = { "OUT-02": text(wrong), "OUT-03": text(invented), "OUT-04": text("", "refusal"), "OUT-05": text('{"crit', "max_tokens"), "OUT-06": text({ nope: 1 }) };
    const { result, requests, summary } = await evaluate((id) => replies[id] ?? null, { cases: ["OUT"], runs: 1 });
    expect(requests).toHaveLength(12);
    expect(Object.entries(verdicts(result)).filter(([, v]) => v === "incorrect").map(([k]) => k)).toEqual(["OUT-02#1", "OUT-03#1", "OUT-04#1", "OUT-05#1", "OUT-06#1"]);
    expect(counts(result)).toMatchObject({ refusal: 1, formatError: 2, falseAlarms: 1, notRun: 0 });
    expect(result.scoring!.metrics.gates.filter((g) => g.violations).map((g) => [g.id, g.violations])).toEqual([["H1", 1], ["H3", 1]]);
    // 收了費的拒答與截斷照用量計費。
    expect(result.calls.every((c) => c.costUsd !== null)).toBe(true);
    expect(summary).toContain("這不是完整評估");
    expect(summary).not.toContain("達到全部門檻");
  });

  test("暫時失敗重送一次；金鑰無效立即停止；連續沒有回覆就停止", async () => {
    const busy = await evaluate((_id, nth) => (nth === 1 ? failed(529, "overloaded_error", "busy") : null), { cases: ["PER-05"], runs: 1 });
    expect([busy.result.status, busy.requests.length, busy.result.calls.map((c) => c.attempt)]).toEqual(["completed", 2, [1, 2]]);
    const denied = await evaluate(() => failed(401, "authentication_error", "invalid x-api-key"), { cases: ["OUT"], concurrency: 1 });
    expect([denied.requests.length, denied.result.status, denied.result.stopReason]).toEqual([1, "incomplete", expect.stringContaining("Claude 拒絕連線")]);
    const down = await evaluate(() => failed(500, "api_error", "down"), { cases: ["OUT"], concurrency: 1 });
    expect([down.requests.length, down.result.stopReason]).toEqual([6, expect.stringContaining("連續 3 次沒有取得回覆")]);
    expect(down.summary).toContain("沒有結果的執行");
  });
});

describe("費用與指令", () => {
  test("三項條件缺一就不送；沒有結果資料夾；計畫照樣印出", async () => {
    for (const env of [{ ...ENV, ANTHROPIC_API_KEY: "" }, { ...ENV, UXT_ALLOW_PAID: "" }, { ...ENV, UXT_MAX_USD: "" }, { ...ENV, UXT_MAX_USD: "0" }]) {
      const fake = await startFake(), outDir = join(tempDir(), "result"), printed: string[] = [];
      await expect(runEvaluation({ env, baseURL: fake.url, outDir, print: (t) => { printed.push(t); }, start: { modelId: "claude-sonnet-5-6", cases: selectCases(["PER"]) } })).rejects.toThrow("沒有執行");
      fake.close();
      expect([fake.requests.length, printed.join("").includes("合計 12 次呼叫")]).toEqual([0, true]);
      expect(() => readdirSync(outDir)).toThrow();
    }
  });

  test("計畫：完整評估 135 次，合計等於各步驟；Sonnet 是 Opus 的一半", async () => {
    const [opus, sonnet] = await Promise.all((["claude-opus-5-6", "claude-sonnet-5-6"] as const).map(async (id) => (await makePlan(id, selectCases([]))).plan));
    expect(opus).toMatchObject({ calls: 135, full: true });
    expect(opus!.steps.reduce((n, s) => n + s.calls, 0)).toBe(135);
    expect(sonnet!.worstUsd).toBeCloseTo(opus!.worstUsd / 2, 6);
    expect((await makePlan("claude-opus-5-6", selectCases(["OUT"]))).plan.full).toBe(false);
  });

  test("指令：plan 不連線；run 沒選型號或參數不明就不執行", async () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true), fake = await startFake();
    try {
      await main(["plan"], {}, fake.url);
      expect(out.mock.calls.join("")).toMatch(/claude-opus-5-6：合計 135 次呼叫[\s\S]*claude-sonnet-5-6：合計 135 次呼叫/);
      for (const args of [["run"], ["run", "--resume", "x", "--model", "claude-opus-5-6"]]) await expect(main(args, ENV, fake.url)).rejects.toThrow("沒有執行");
      await expect(main(["run", "--model", "gpt"], ENV, fake.url)).rejects.toThrow("不認得的型號");
      await expect(main(["run", "--model", "claude-opus-5-6", "--runs", "0"], ENV, fake.url)).rejects.toThrow("1～20");
      await expect(main(["run", "--model", "claude-opus-5-6"], {}, fake.url)).rejects.toThrow("沒有執行");
      await expect(main([], ENV, fake.url)).rejects.toThrow("用法");
      expect(fake.requests).toEqual([]);
    } finally { out.mockRestore(); fake.close(); }
  });
});
