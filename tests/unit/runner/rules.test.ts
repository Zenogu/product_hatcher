// evals/cases 的規則案例，以及判定複核、登入步驟與提示內容的純邏輯檢查。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { REASONS, steps, tools } from "../../../src/server/runner/catalog.ts";
import { checkByProgram, reviewJudgment } from "../../../src/server/runner/judge.ts";
import { renderPrompt } from "../../../src/server/runner/prompt.ts";
import { nextSignInStep, signInStart } from "../../../src/server/runner/sign-in.ts";
import { readDecision } from "../../../src/server/runner/talk.ts";
import { acceptGiveUp, deriveOutcome, deriveReviewReasons, maxModelTurns, sameActionKey } from "../../../src/shared/derive.ts";
import { createRedactor } from "../../../src/server/secrets/redact.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const RULES: Record<string, (input: any) => unknown> = {
  outcome({ verdicts, blockedReason, giveUpAfter, ...rest }) {
    const state = { ...rest, judgment: verdicts && { criteria: verdicts.map((verdict: string) => ({ verdict })), blockedReason } }, result = deriveOutcome(state, REASONS);
    return { ...result, reviewReasons: deriveReviewReasons({ ...state, ...result }, giveUpAfter) };
  },
  give_up: (input) => ({ accepted: acceptGiveUp(input) }),
  turn_limit: ({ maxActions }) => ({ maxModelTurns: maxModelTurns({ maxActions }, JSON.parse(read("contracts/examples/valid/run_full/run.json")).run.snapshot.limits) }),
  same_action({ a, b }) { const before = { state: { pageKey: "同一頁" }, scroll: { x: 0, y: 0 } } as never; return { same: sameActionKey(a, before) === sameActionKey(b, before) }; },
};
// progress_replay 在 tests/integration/runner/attempt.test.ts 實際經過任務迴圈重跑。
describe("evals/cases/rules.json", () => {
  const cases = (JSON.parse(read("evals/cases/rules.json")) as any[]).filter((c) => c.rule !== "progress_replay");
  test.for(cases.map((c) => [c.id, c.title, c] as const))("%s %s", ([, , c]) => expect(RULES[c.rule]!(c.input)).toEqual(c.expected));
});

describe("判定複核", () => {
  const evidence = [{ evidenceId: "evd_1", visibleText: "首頁", url: "https://shop.example/" }, { evidenceId: "evd_2", visibleText: "訂單 已寄出", url: "https://shop.example/orders?id=7" }] as never[];
  const answer = (criteria: object[], more = {}) => ({ criteria: criteria.map((c) => ({ criterionId: "crt_a", verdict: "met", rationale: "看得到", quote: null, evidenceIds: ["evd_2"], ...c })), blockedReason: null, blockedRationale: null, blockedEvidenceIds: [], ...more }) as never;
  test("正確的引用原樣採用；空白差異不影響", () => {
    expect(reviewJudgment(answer([{ quote: "訂單  已寄出" }]), ["crt_a"], evidence)).toMatchObject({ problems: [], judgment: { criteria: [{ verdict: "met", judgedBy: "model" }] } });
  });
  test.for([["文字在別張畫面", [{ quote: "首頁" }]], ["不是本任務的證據", [{ evidenceIds: ["evd_2", "evd_9"] }]], ["沒有證據", [{ evidenceIds: [] }]], ["重複核對", [{}, {}]], ["漏掉條件", [{ criterionId: "crt_b" }]], ["沒有說明", [{ rationale: " " }]]] as const)("%s：改為無法確認", ([, criteria]) => {
    const { problems, judgment } = reviewJudgment(answer([...criteria]), ["crt_a"], evidence);
    expect(problems).toHaveLength(1);
    expect(judgment.criteria).toMatchObject([{ criterionId: "crt_a", verdict: "uncertain", quote: null }]);
  });
  test("缺少條件的主張沒有證據就不採用", () => {
    const blocked = { blockedReason: "login_required", blockedRationale: "要求登入" };
    expect(reviewJudgment(answer([{}], { ...blocked, blockedEvidenceIds: ["evd_1"] }), ["crt_a"], evidence).judgment.blockedReason).toBe("login_required");
    for (const ids of [[], ["evd_9"]]) expect(reviewJudgment(answer([{}], { ...blocked, blockedEvidenceIds: ids }), ["crt_a"], evidence)).toMatchObject({ judgment: { blockedReason: null }, problems: [expect.any(String)] });
  });
  test("程式檢查所有畫面，不只最後一張", () => {
    const task = { successCriteria: [["crt_1", "visible_text", "首頁"], ["crt_2", "url_contains", "/orders?id=7"], ["crt_3", "visible_text", "已取消"], ["crt_4", "semantic", null]].map(([criterionId, check, expected]) => ({ criterionId, description: "x", check, expected })) } as never;
    const found = checkByProgram(task, evidence, { target: { kind: "original" }, project: { url: "https://shop.example/" } } as never);
    expect(found.map((c) => [c.criterionId, c.verdict, c.quote, c.evidenceIds])).toEqual([["crt_1", "met", "首頁", ["evd_1"]], ["crt_2", "met", null, ["evd_2"]], ["crt_3", "not_met", null, ["evd_2"]]]);
  });
});

describe("登入步驟", () => {
  const screen = (...list: [string, string | null][]) => ({ elements: list.map(([role, visibleLabel], i) => ({ elementId: `e${i}`, role, visibleLabel, enabled: true })) }) as never;
  const FORM = screen(["link", "會員登入"], ["textbox", "搜尋"], ["textbox", "帳號"], ["password", "密碼"], ["button", "登入"]), start = signInStart();
  test("先找入口，再填密碼欄前一個輸入框、密碼，最後送出", () => {
    expect(nextSignInStep(screen(["button", "加入購物車"], ["link", "會員登入"]), start)).toMatchObject({ do: "call", call: { name: "click", input: { elementId: "e1" } } });
    expect(nextSignInStep(FORM, start)).toMatchObject({ call: { name: "type_text", input: { elementId: "e2", credentialField: "username", text: null } } });
    expect(nextSignInStep(FORM, { ...start, username: true })).toMatchObject({ call: { input: { elementId: "e3", credentialField: "password" } } });
    expect(nextSignInStep(FORM, { ...start, username: true, password: true })).toMatchObject({ call: { name: "click", input: { elementId: "e4" } }, then: { submitted: true } });
    expect(nextSignInStep(screen(["password", null], ["button", null]), { ...start, password: true })).toMatchObject({ call: { name: "press_key", input: { key: "Enter" } } });
  });
  test("送出後：表單消失才算成功；還在就先等一次，再判定帳密不被接受", () => {
    const sent = { ...start, username: true, password: true, submitted: true };
    expect(nextSignInStep(screen(["link", "訂單"]), sent)).toEqual({ do: "done" });
    expect(nextSignInStep(FORM, sent)).toEqual({ do: "wait" });
    expect(nextSignInStep(FORM, { ...sent, waited: true })).toMatchObject({ do: "fail", reason: "credentials_rejected" });
  });
  test("已經登入就不再登入；同一個入口不重複嘗試", () => {
    expect(nextSignInStep(screen(["button", "登出"]), start)).toEqual({ do: "done" });
    expect(nextSignInStep(screen(["link", "會員登入"]), { ...start, tried: ["會員登入"] })).toMatchObject({ do: "fail", reason: "start_state_not_reached" });
  });
});

describe("模型輸入與輸出", () => {
  const prompt = { promptId: "action-decision" as const, text: read("prompts/action-decision.v2.md") };
  const inputs = { persona_profile: { name: "小青", goal: "查 {{task_goal}}", productFamiliarity: "low", operationExperience: "medium", explorationPatience: "medium" }, strategy_rules: ["先看標題"], task_goal: "用 secret-pw 查訂單", available_data: [], allowed_scope: "這個網站", stop_boundaries: [] };
  test("只能放契約列出的輸入；內容不會被再次展開，並會遮蔽密碼", () => {
    const profile = steps.find((s) => s.promptId === "action-decision")!;
    expect(profile.inputs.map((x) => x.name).sort()).toEqual(Object.keys(inputs).sort());
    const { system, user } = renderPrompt(prompt, inputs, createRedactor(["secret-pw"]));
    expect(system).toContain("查 {{task_goal}}");
    expect(user).not.toContain("secret-pw");
    expect(() => renderPrompt(prompt, { ...inputs, success_criteria: [] }, String)).toThrow("契約");
  });
  test("回覆 → 決定；沒有工具、參數不對、空白說明都是格式錯誤", () => {
    const use = (name: string, input: unknown) => [{ type: "tool_use", id: "t", name, input }] as never;
    expect(readDecision(use("wait_and_observe", { reason: "x" }), null)).toEqual({ kind: "look" });
    expect(readDecision(use("finish_task", { claim: "gave_up", explanation: "找不到" }), null)).toEqual({ kind: "finish", claim: "gave_up", explanation: "找不到" });
    for (const bad of [[{ type: "text", text: "…" }] as never, use("finish_task", { claim: "done", explanation: "x" }), use("finish_task", { claim: "completed", explanation: " " }), use("run_script", {}), use("click", { elementId: "e1", clickCount: 9 }), use("click", null)]) expect(readDecision(bad, null)).toBeNull();
    expect(tools.map((t) => (t as { name: string }).name)).toContain("finish_task");
  });
});
