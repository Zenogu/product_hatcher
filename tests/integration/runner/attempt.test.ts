// 任務迴圈：限制、停止、判定與存檔。瀏覽器照劇本回應，模型是本機的假伺服器。
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, test } from "vitest";
import { BrowserError } from "../../../src/server/browser/errors.ts";
import type { SuccessJudgment } from "../../../src/shared/generated/model-outputs.schema.d.ts";
import type { Storage } from "../../../src/server/storage/index.ts";
import { ApiError } from "../../../src/server/errors.ts";
import { failure } from "../server/helpers.ts";
import { fakeBrowser, type Effect, type Screen, type Script } from "./fake-browser.ts";
import { claude, evalCases, evidenceIn, finish, look, metBy, notMet, onlyAppends, press, semantic, steps, verdict, visible, world, type Brain } from "./support.ts";

const HOME: Screen = { text: "首頁", elements: [["button", "下一步"], ["link", "說明"]] }, DONE: Screen = { text: "這裡是答案", elements: [["button", "下一步"]] };
const next = (view: Parameters<Brain>[0]) => press(view, "下一步");
const toDone: Script = { first: HOME, act: ({ label }) => (label === "下一步" ? { to: DONE } : {}) };
const stuck: Script = { first: HOME };
const outcomeOf = ({ attempt: a }: { attempt: { scheduleStatus: string; stopReason: unknown; outcome: unknown; outcomeReason: unknown; reviewReasons: unknown } }) => [a.scheduleStatus, a.stopReason, a.outcome, a.outcomeReason, a.reviewReasons];
const hang = () => {};

describe("對話", () => {
  test("完成任務：只往後加、thinking 原樣送回、看不到不該看的內容", async () => {
    const w = await world({ tasks: [{ goal: "找出答案", successCriteria: [visible("這裡是答案", "crt_secret")], stopBoundaries: [{ boundaryId: "bnd_a", description: "不可付款", blockedLabels: ["祕密標籤"] }], startConditions: { requiredData: ["站內要有一筆祕密資料"] } }] });
    const ai = await claude(steps(next, finish("completed"))), result = await w.attempt(ai, fakeBrowser(toDone).browser);
    expect(outcomeOf(result)).toEqual(["finished", "persona_claimed_completed", "completed", "success_criteria_met", []]);
    expect(result).toMatchObject({ endsRun: null, error: null, attempt: { actionCount: 1, modelTurnCount: 3, preparationActionCount: 0, judgmentStatus: "judged", startConditionCheck: { status: "met", unverified: ["站內要有一筆祕密資料"] } } });
    expect(ai.decisions).toHaveLength(3);
    expect(ai.judgments).toHaveLength(0); // 程式條件已全部符合，不必再問
    onlyAppends(ai.decisions);
    expect(ai.decisions[2].messages[3].content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig-2" });
    expect(ai.decisions[0]).toMatchObject({ tool_choice: { type: "auto", disable_parallel_tool_use: true }, max_tokens: 8000, output_config: { effort: "medium" } });
    // 第一則訊息不含網頁內容；網頁內容只在工具結果中。
    expect(JSON.stringify(ai.decisions[0])).not.toContain("首頁");
    const sent = JSON.stringify(ai.decisions);
    for (const secret of ["crt_secret", "成功條件", "127.0.0.1", "祕密標籤", "祕密資料", "不可送給模型的標題", "noProgress", "maxActions", "剩餘", w.run.snapshot.personaSet.personas[0]!.strategySummary, w.run.snapshot.personaSet.personas[1]!.name]) expect(sent).not.toContain(secret);
    const saved = await w.audit(result);
    expect(saved.events.map((e) => e.type)).toEqual(["attempt.status_changed", "progress.updated", "progress.updated", "action.recorded", "progress.updated", "progress.updated", "attempt.status_changed"]);
    expect(saved.events.flatMap((e) => (e.type === "progress.updated" ? [[e.data.stage, e.data.currentActionCount]] : []))).toEqual([["checking_start_conditions", 0], ["executing_task", 0], ["executing_task", 1], ["judging_result", 1]]);
  });

  test("格式錯誤的回覆丟棄後重送，不寫入歷史，但計入回合", async () => {
    const w = await world(), bad = { raw: [{ type: "text", text: "我想按下一步" }], stop: "end_turn" };
    const ai = await claude(steps(() => bad, () => ({ name: "click", input: { elementId: "e1", clickCount: 9 } }), next, finish("completed"))), result = await w.attempt(ai, fakeBrowser(toDone).browser);
    expect(result.attempt).toMatchObject({ outcome: "completed", modelTurnCount: 5, actionCount: 1 });
    expect(ai.decisions[2].messages).toEqual(ai.decisions[1].messages);
    expect(ai.decisions[3].messages).toEqual(ai.decisions[1].messages);
    expect(JSON.stringify(ai.decisions)).not.toContain("我想按下一步");
    onlyAppends(ai.decisions);
    await w.audit(result);
  });

  test("一次給多個動作時只執行第一個，其餘回覆未執行", async () => {
    const w = await world(), use = (id: string) => ({ type: "tool_use", id, name: "click", input: { elementId: "e1", x: null, y: null, clickCount: 1, reason: "x" } });
    const ai = await claude(steps(() => ({ raw: [use("a"), use("b")] }), finish("completed"))), fake = fakeBrowser(toDone), result = await w.attempt(ai, fake.browser);
    expect(fake.acted).toBe(1);
    const results = ai.decisions[2].messages.at(-1).content;
    expect(results.map((r: any) => [r.tool_use_id, JSON.parse(r.content[0].text).ok])).toEqual([["a", true], ["b", false]]);
    await w.audit(result);
  });

  test("還沒看過畫面就想操作：不執行，也不計次", async () => {
    const w = await world(), blind = { name: "click", input: { elementId: "e1", x: null, y: null, clickCount: 1, reason: "猜的" } };
    const ai = await claude(({ turn }) => (turn <= 2 ? blind : finish("completed"))), fake = fakeBrowser(toDone), result = await w.attempt(ai, fake.browser);
    expect(fake.acted).toBe(1);
    expect(JSON.parse(ai.decisions[1].messages.at(-1).content[0].content[0].text)).toMatchObject({ ok: false, actionStatus: null, observation: { visibleText: "首頁" } });
    expect(result.attempt).toMatchObject({ actionCount: 1, modelTurnCount: 3, outcome: "completed" });
    await w.audit(result);
  });
});

describe("限制", () => {
  test("同一動作一直沒有進展就停下", async () => {
    const w = await world(), ai = await claude(steps(next), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "no_progress_limit_reached", "not_completed", "no_progress_limit_reached", []]);
    expect(result.attempt).toMatchObject({ actionCount: 4, deadEndCount: 1 });
    await w.audit(result);
  });

  test("只有程式能核對的條件時，判定回覆空清單也算有效；有語意條件時仍是格式錯誤", async () => {
    const none = { ...verdict([]), criteria: [] } as unknown as SuccessJudgment;
    const w = await world(), ai = await claude(steps(next), () => none), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "no_progress_limit_reached", "not_completed", "no_progress_limit_reached", []]);
    expect(ai.judgments).toHaveLength(1);
    expect(result.attempt.judgment!.criteria).toEqual([expect.objectContaining({ judgedBy: "executor", verdict: "not_met" })]);
    await w.audit(result);

    const other = await world({ tasks: [{ successCriteria: [semantic("看得到結果")] }] }), strict = await claude(steps(next), () => none), rejected = await other.attempt(strict, fakeBrowser(stuck).browser);
    expect(rejected.attempt).toMatchObject({ outcome: "execution_error", outcomeReason: "model_output_invalid", judgmentStatus: "failed" });
    await other.audit(rejected);
  });

  test("最後一次操作剛好完成，仍是完成", async () => {
    const w = await world({ tasks: [{ maxActions: 2 }] }), ai = await claude(steps((v) => press(v, "說明"), next)), result = await w.attempt(ai, fakeBrowser(toDone).browser);
    expect(outcomeOf(result)).toEqual(["finished", "action_limit_reached", "completed", "success_criteria_met", []]);
    await w.audit(result);
  });

  test("模型回合用完：未完成，並標示複查", async () => {
    const w = await world({ tasks: [{ maxActions: 1 }], limits: { modelTurnsPerAction: 1, extraModelTurns: 1 } }), ai = await claude(() => look, () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "model_turn_limit_reached", "not_completed", "model_turn_limit_reached", ["model_turn_limit"]]);
    expect(ai.decisions).toHaveLength(2);
    await w.audit(result);
  });

  test("只看不操作：第 3 次提醒，第 5 次停止，不透露次數", async () => {
    const w = await world(), ai = await claude(() => look, () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "idle_turn_limit_reached", "execution_error", "idle_turn_limit_reached", []]);
    expect(ai.decisions).toHaveLength(5);
    const messages = ai.decisions.at(-1).messages.filter((m: any) => Array.isArray(m.content) && m.content[0].type === "tool_result").map((m: any) => JSON.parse(m.content[0].content[0].text).message as string);
    expect(messages.map((m: string) => m.includes("沒有操作"))).toEqual([false, false, true, false]);
    expect(messages.join()).not.toMatch(/\d/);
    await w.audit(result);
  });

  test("連續三次格式錯誤就停下；中間有一次正常就重新計算", async () => {
    const bad = { raw: [{ type: "text", text: "…" }], stop: "end_turn" }, w = await world();
    const ai = await claude(steps(() => bad, () => bad, next, () => bad), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "model_output_invalid", "execution_error", "model_output_invalid", []]);
    expect(result.attempt).toMatchObject({ modelTurnCount: 7, actionCount: 1 });
    await w.audit(result);
  });

  test("單一任務超過總時間：取消等待中的請求，並照樣判定", async () => {
    const w = await world({ attemptTimeoutMs: 1500 }), ai = await claude(steps(() => hang), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "attempt_timeout", "execution_error", "attempt_timeout", []]);
    expect(ai.judgments).toHaveLength(1);
    await w.audit(result);
  });

  test("碰到停止邊界就結束並判定", async () => {
    const w = await world({ tasks: [{ successCriteria: [semantic("停在核對畫面")] }] });
    const ai = await claude(steps(next), (body) => verdict([metBy("crt_b", evidenceIn(body)[0]!.evidenceId, "首頁")]));
    const result = await w.attempt(ai, fakeBrowser({ first: HOME, act: () => ({ fail: { status: "rejected", code: "stop_boundary" }, stopReason: "stop_boundary_reached" }) }).browser);
    expect(outcomeOf(result)).toEqual(["finished", "stop_boundary_reached", "completed", "success_criteria_met", []]);
    expect(result.attempt.actionCount).toBe(1);
    await w.audit(result);
  });
});

describe("放棄與缺少條件", () => {
  test("太早放棄會被退回一次；沒有新操作又再放棄就接受並標示", async () => {
    const w = await world({ giveUpAfter: 4 }), ai = await claude(steps(finish("gave_up")), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "persona_gave_up", "not_completed", "persona_gave_up", ["early_give_up"]]);
    expect(JSON.parse(ai.decisions[2].messages.at(-1).content[0].content[0].text)).toMatchObject({ ok: false, errorCode: "give_up_not_accepted" });
    await w.audit(result);
  });

  test("退回後有新操作，下一次太早放棄會再退回；走不通夠多次才直接接受", async () => {
    const w = await world({ giveUpAfter: 2 });
    const ai = await claude(steps(finish("gave_up"), next, finish("gave_up"), (v) => press(v, "說明"), finish("gave_up")), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "persona_gave_up", "not_completed", "persona_gave_up", []]);
    expect(result.attempt).toMatchObject({ actionCount: 2, deadEndCount: 2, modelTurnCount: 6 });
    await w.audit(result);
  });

  test("回報缺少條件：有畫面證據才算條件不足", async () => {
    for (const proven of [true, false]) {
      const w = await world(), ai = await claude(steps(finish("blocked")), (body) => verdict([], proven ? { blockedReason: "login_required", blockedRationale: "畫面要求登入", blockedEvidenceIds: [evidenceIn(body)[0]!.evidenceId] } : {}));
      const result = await w.attempt(ai, fakeBrowser(stuck).browser);
      expect(outcomeOf(result)).toEqual(proven ? ["finished", "persona_reported_blocked", "blocked_precondition", "login_required", []] : ["finished", "persona_reported_blocked", "not_completed", "blocked_claim_unverified", ["blocked_claim_unverified"]]);
      await w.audit(result);
    }
  });

  test("自稱完成但畫面沒有：未完成", async () => {
    const w = await world(), ai = await claude(steps(finish("completed", "祕密主張")), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
    expect(outcomeOf(result)).toEqual(["finished", "persona_claimed_completed", "not_completed", "success_not_met", []]);
    await w.audit(result);
  });
});

describe("判定", () => {
  const tasks = [{ successCriteria: [semantic("看得到答案"), visible("這裡是答案")] }];
  test("看不到主張與自述理由；附上起始與最後三張截圖", async () => {
    const w = await world({ tasks }), ai = await claude(steps((v) => press(v, "說明"), (v) => press(v, "說明"), (v) => press(v, "說明"), next, finish("completed", "祕密主張")), (body) => verdict([metBy("crt_b", evidenceIn(body).at(-1)!.evidenceId, "這裡是答案")]));
    const result = await w.attempt(ai, fakeBrowser(toDone).browser), body = ai.judgments[0], text = JSON.stringify(body);
    expect(result.attempt).toMatchObject({ outcome: "completed", judgment: { criteria: [{ criterionId: "crt_b", judgedBy: "model" }, { criterionId: "crt_a", judgedBy: "executor", quote: "這裡是答案" }] } });
    for (const secret of ["祕密主張", "persona_claimed_completed", "畫面上有「說明」", "127.0.0.1", "crt_a", "不可送給模型的標題"]) expect(text).not.toContain(secret);
    expect(text).toContain("persona_ended");
    expect(body.messages[0].content.filter((c: any) => c.type === "image")).toHaveLength(4);
    expect(body).toMatchObject({ output_config: { effort: "high", format: { type: "json_schema" } } });
    await w.audit(result);
  });

  test("引用不符時重試一次；改正後採用", async () => {
    const w = await world({ tasks }), ai = await claude(steps(next, finish("completed")), (body, n) => verdict([metBy("crt_b", evidenceIn(body).at(-1)!.evidenceId, n === 1 ? "捏造的文字" : "這裡是答案")]));
    const result = await w.attempt(ai, fakeBrowser(toDone).browser);
    expect(outcomeOf(result)).toEqual(["finished", "persona_claimed_completed", "completed", "success_criteria_met", []]);
    onlyAppends(ai.judgments);
    expect(ai.judgments).toHaveLength(2);
    await w.audit(result);
  });

  test("引用一直不符：改為無法確認，絕不維持完成", async () => {
    const fakes = [(id: string) => metBy("crt_b", id, "捏造的文字"), () => metBy("crt_b", "evd_other"), () => ({ ...metBy("crt_b", "x"), evidenceIds: [] }), (id: string) => metBy("crt_other", id)];
    await Promise.all(fakes.map(async (fake) => {
      const w = await world({ tasks }), ai = await claude(steps(next, finish("completed")), (body) => verdict([fake(evidenceIn(body).at(-1)!.evidenceId)])), result = await w.attempt(ai, fakeBrowser(toDone).browser);
      expect(outcomeOf(result)).toEqual(["finished", "persona_claimed_completed", "not_completed", "success_unverified", ["criterion_uncertain", "citation_check_failed"]]);
      expect(ai.judgments).toHaveLength(2);
      await w.audit(result);
    }));
  });

  test("判定請求失敗：執行錯誤，不補造判定", async () => {
    const bad = { raw: [{ type: "text", text: "不是 JSON" }] }, cases = [[() => bad, "model_output_invalid", 3, null], [() => failure(400, "billing_error", "Your credit balance is too low"), "model_quota_exceeded", 1, "model_quota_exceeded"], [() => ({ raw: [], stop: "refusal" }), "model_refused", 1, null]] as const;
    await Promise.all(cases.map(async ([answer, reason, requests, ends]) => {
      const w = await world({ tasks }), ai = await claude(steps(next, finish("completed")), () => { const a = answer(); return typeof a === "function" ? (r) => a(r, null as never) : a as never; }), result = await w.attempt(ai, fakeBrowser(toDone).browser);
      expect(outcomeOf(result)).toEqual(["finished", "persona_claimed_completed", "execution_error", reason, []]);
      expect(result).toMatchObject({ endsRun: ends, attempt: { judgmentStatus: "failed", judgment: null } });
      expect(ai.judgments).toHaveLength(requests);
      await w.audit(result);
    }));
  });
});

describe("執行錯誤", () => {
  const broken = (status: number, type: string, text?: string): Brain => () => (response) => failure(status, type, text)(response, null as never);
  test("模型無法使用：保留證據，不再送判定請求；金鑰與額度會結束整輪", async () => {
    const cases: [Brain, string, string | null, number][] = [
      [broken(401, "authentication_error"), "model_auth_failed", "model_auth_failed", 0], [broken(402, "billing_error"), "model_quota_exceeded", "model_quota_exceeded", 0],
      [broken(529, "overloaded_error"), "model_unavailable", null, 2], [() => hang, "model_timeout", null, 2],
    ];
    await Promise.all(cases.map(async ([brain, reason, ends, retries]) => {
      const w = await world({ tasks: [{ successCriteria: [semantic("看得到答案")] }], limits: { modelRequestTimeoutMs: 1500 } }), ai = await claude(steps(next, brain)), result = await w.attempt(ai, fakeBrowser(stuck).browser);
      expect(outcomeOf(result)).toEqual(["finished", reason, "execution_error", reason, []]);
      expect(result).toMatchObject({ endsRun: ends, attempt: { judgmentStatus: "not_judged", modelRetryCount: retries, modelTurnCount: 2, actionCount: 1 } });
      expect(ai.judgments).toHaveLength(0);
      expect((await w.audit(result)).evidence).toHaveLength(2);
    }));
  });

  test("拒答與內容太長：執行錯誤，仍會判定", async () => {
    for (const [stop, reason] of [["refusal", "model_refused"], ["model_context_window_exceeded", "model_context_exceeded"]] as const) {
      const w = await world(), ai = await claude(steps(() => ({ raw: [], stop })), () => verdict([])), result = await w.attempt(ai, fakeBrowser(stuck).browser);
      expect(outcomeOf(result)).toEqual(["finished", reason, "execution_error", reason, []]);
      expect(ai.judgments).toHaveLength(1);
      await w.audit(result);
    }
  });

  test("額度用完之前已有完整成功畫面：完成，但整輪仍要結束", async () => {
    const w = await world(), ai = await claude(steps(next, broken(402, "billing_error"))), result = await w.attempt(ai, fakeBrowser(toDone).browser);
    expect(outcomeOf(result)).toEqual(["finished", "model_quota_exceeded", "completed", "success_criteria_met", []]);
    expect(result.endsRun).toBe("model_quota_exceeded");
    await w.audit(result);
  });

  test("瀏覽器當掉或工具失敗：保留已有證據；成功畫面已保存就仍是完成（ENG-F04、ENG-F14）", async () => {
    const cases: [Effect, string, boolean][] = [
      [{ fail: { status: "unknown", code: "browser_error" }, blank: true, stopReason: "browser_crashed" }, "browser_crashed", false], [{ fail: { status: "unknown", code: "browser_error" }, blank: true, stopReason: "browser_tool_failed" }, "browser_tool_failed", false],
      [{ throws: new BrowserError("browser_crashed") }, "browser_crashed", false], [{ throws: new Error("非預期") }, "browser_tool_failed", false],
      [{ fail: { status: "unknown", code: "browser_error" }, blank: true, stopReason: "browser_crashed" }, "browser_crashed", true],
    ];
    await Promise.all(cases.map(async ([effect, reason, success]) => {
      const w = await world(), ai = await claude(steps(next, (v) => press(v, "下一步")), () => verdict([]));
      const result = await w.attempt(ai, fakeBrowser({ first: HOME, act: (_, __, n) => (n === 1 ? { to: success ? DONE : { ...HOME, text: "第二頁" } } : effect) }).browser);
      expect(outcomeOf(result)).toEqual(["finished", reason, ...(success ? ["completed", "success_criteria_met"] : ["execution_error", reason]), []]);
      expect(result.attempt.actionCount).toBe(2);
      const saved = await w.audit(result);
      expect(saved.evidence).toHaveLength(2);
      expect(saved.actions.at(-1)).toMatchObject({ status: "unknown" });
    }));
  });

  test("瀏覽器啟動失敗，或起始頁打不開", async () => {
    const w = await world(), ai = await claude(steps(next));
    const launch = await w.attempt(ai, async () => { throw new BrowserError("browser_tool_failed"); });
    expect(outcomeOf(launch)).toEqual(["finished", "browser_tool_failed", "execution_error", "browser_tool_failed", []]);
    const away = await w.attempt(ai, fakeBrowser({ first: HOME, access: { status: "unreachable", message: "無法連線到這個網址。" }, startStop: "site_unreachable" }).browser, { task: 1 });
    expect(outcomeOf(away)).toEqual(["finished", "site_unreachable", "execution_error", "site_unreachable", []]);
    expect(away.attempt).toMatchObject({ judgmentStatus: "not_judged", outcomeMessage: "無法連線到這個網址。" });
    expect(ai.requests).toHaveLength(0);
    await w.audit(away);
  });
});

describe("存檔失敗", () => {
  /** 第 n 次寫入符合的檔案起，全部失敗。 */
  const failing = (match: RegExp, after: number) => (real: Storage): Storage => {
    let count = 0;
    const guard = (path: string) => { if (count || match.test(path)) if (++count > after || count > 1 && after === 0) throw new ApiError("storage_failed"); };
    return { ...real, append: async (f, v) => { guard(f.path); await real.append(f, v); }, write: async (f, v) => { guard(f.path); await real.write(f, v); }, writePng: async (f, d) => { guard(f.path); await real.writePng(f, d); } };
  };
  test.for([["狀態", /attempts\.json$/, 0, 0], ["截圖", /\.png$/, 0, 0], ["操作", /actions\.jsonl$/, 0, 0]] as const)("一開始就存不了%s：要求結束整輪", async ([, match, after, actions]) => {
    const w = await world({ storage: failing(match, after) }), ai = await claude(steps(next)), fake = fakeBrowser(toDone), result = await w.attempt(ai, fake.browser);
    expect(outcomeOf(result)).toEqual(["finished", "storage_failed", "execution_error", "storage_failed", []]);
    expect(result.endsRun).toBe("storage_failed");
    expect(result.attempt.actionCount).toBe(actions);
    expect(ai.judgments).toHaveLength(0);
  });

  test("操作送出後才存不了：不採用沒存好的成功畫面，操作仍計次，也不送出事件", async () => {
    const w = await world({ storage: (real) => { let broken = false; return { ...real, writePng: async (f, d) => { if (Buffer.from(d).includes("答案")) broken = true; if (broken) throw new ApiError("storage_failed"); await real.writePng(f, d); }, append: async (f, v) => { if (broken) throw new ApiError("storage_failed"); await real.append(f, v); }, write: async (f, v) => { if (broken) throw new ApiError("storage_failed"); await real.write(f, v); } }; } });
    const ai = await claude(steps(next)), result = await w.attempt(ai, fakeBrowser(toDone).browser);
    expect(outcomeOf(result)).toEqual(["finished", "storage_failed", "execution_error", "storage_failed", []]);
    expect(result).toMatchObject({ endsRun: "storage_failed", attempt: { actionCount: 1 } });
    expect(w.events.filter((e) => e.type === "action.recorded")).toHaveLength(0);
    expect((await w.record()).actions).toMatchObject([{ status: "in_progress", dispatched: true }]);
    expect((await w.record()).attempts[0]!.scheduleStatus).toBe("running"); // 下次啟動時由復原標為中斷
  });
});

describe("人工停止", () => {
  const interrupted = ["interrupted", null, null, null, []];
  const start = async (script: Script, brain: (stop: () => void) => Brain, judge?: Parameters<typeof claude>[1]) => {
    const w = await world({ tasks: [{ successCriteria: [visible("這裡是答案"), semantic("看得到答案")] }] });
    const ai = await claude(brain(() => w.stop.abort()), judge), fake = fakeBrowser(script), result = await w.attempt(ai, fake.browser);
    return { w, ai, fake, result };
  };
  test("派發前就停止：標為未執行，不開瀏覽器", async () => {
    const w = await world(), ai = await claude(steps(next));
    w.stop.abort();
    const result = await w.attempt(ai, async () => { throw new Error("不該開啟"); });
    expect(result.attempt).toMatchObject({ scheduleStatus: "not_run", scheduleReason: "user_stopped", startedAt: null });
    expect(ai.requests).toHaveLength(0);
    await w.audit(result);
  });

  test("等待模型時停止：立刻取消請求，不再操作或判定", async () => {
    const { w, ai, fake, result } = await start(toDone, (stop) => steps(next, () => { setTimeout(stop, 50); return hang; }));
    expect(outcomeOf(result)).toEqual(interrupted);
    expect(result.attempt).toMatchObject({ scheduleReason: "user_stopped", judgmentStatus: "not_judged", judgment: null, actionCount: 1 });
    expect([fake.acted, ai.judgments.length, ai.decisions.length]).toEqual([1, 0, 3]);
    expect((await w.audit(result)).events.at(-1)).toMatchObject({ type: "attempt.status_changed", data: { attempt: { scheduleStatus: "interrupted" } } });
  });

  test("模型回覆的同時停止：不送出那個操作", async () => {
    const { w, fake, result } = await start(toDone, (stop) => steps((v) => { stop(); return next(v); }));
    expect(outcomeOf(result)).toEqual(interrupted);
    expect(fake.acted).toBe(0);
    await w.audit(result);
  });

  test("操作送出途中停止：保存那一個操作的結果，之後不再請求；即使已有成功畫面也不判定", async () => {
    let stopNow = () => {};
    const { w, ai, fake, result } = await start({ first: HOME, act: async () => { stopNow(); await sleep(50); return { to: DONE }; } }, (stop) => { stopNow = stop; return steps(next); });
    expect(outcomeOf(result)).toEqual(interrupted);
    expect([fake.acted, ai.decisions.length, ai.judgments.length]).toEqual([1, 2, 0]);
    const saved = await w.audit(result);
    expect(saved.actions).toMatchObject([{ status: "succeeded" }]);
    expect(saved.evidence.at(-1)!.visibleText).toBe("這裡是答案");
    expect(saved.events.flatMap((e) => (e.type === "progress.updated" ? [e.data.stage] : [])).at(-1)).toBe("stopping");
  });

  test("判定途中停止：不採用判定", async () => {
    let stopNow = () => {};
    const { w, ai, result } = await start(toDone, (stop) => { stopNow = stop; return steps(next, finish("completed")); }, () => { setTimeout(() => stopNow(), 50); return hang; });
    expect(outcomeOf(result)).toEqual(interrupted);
    expect(result.attempt.personaReport).toBeNull();
    expect(ai.judgments).toHaveLength(1);
    await w.audit(result);
  });
});

describe("起始條件", () => {
  test("前置任務沒有完成：不開瀏覽器，直接列為條件不足；完成後就能執行", async () => {
    const w = await world({ tasks: [{}, {}] }), id = w.tasks[0]!.taskId;
    w.tasks[1]!.startConditions.prerequisiteTaskIds = [id];
    w.tasks[2]!.startConditions.prerequisiteTaskIds = [id];
    const none = await claude(steps(next)), blocked = await w.attempt(none, async () => { throw new Error("不該開啟"); }, { task: 1 });
    expect(outcomeOf(blocked)).toEqual(["finished", "prerequisite_task_not_completed", "blocked_precondition", "prerequisite_task_not_completed", []]);
    await w.attempt(await claude(steps(next, finish("completed"))), fakeBrowser(toDone).browser);
    const result = await w.attempt(await claude(steps(next, finish("completed"))), fakeBrowser(toDone).browser, { task: 2 });
    expect(result.attempt.outcome).toBe("completed");
  });

  test("沿用工作階段：瀏覽器已經重開就不能假設狀態還在", async () => {
    const w = await world({ tasks: [{}, { startConditions: { session: "continue" } }, { startConditions: { session: "continue" } }] }), { browser } = fakeBrowser(toDone), go = () => claude(steps(next, finish("completed")));
    await w.attempt(await go(), browser);
    expect((await w.attempt(await go(), browser, { task: 1 })).attempt.outcome).toBe("completed");
    const lost = await w.attempt(await go(), fakeBrowser(toDone).browser, { task: 2 });
    expect(outcomeOf(lost)).toEqual(["finished", "start_state_not_reached", "blocked_precondition", "start_state_not_reached", []]);
    await w.audit(lost);
  });

  const LOGIN_PAGE: Screen = { text: "請先登入", path: "/login", elements: [["link", "會員登入"], ["textbox", null], ["password", null], ["button", "登入"]] }, SHOP: Screen = { text: "商品", elements: [["link", "會員登入"], ["button", "下一步"]] };
  const shop = (accepted: boolean): Script => ({ first: SHOP, act: ({ label }) => ({ to: label === "會員登入" ? LOGIN_PAGE : label === "登入" ? (accepted ? { text: "會員中心" } : LOGIN_PAGE) : label === "下一步" ? DONE : undefined! }) });
  const member = { login: "logged_in" as const, credentialRef: "cred_test" };
  test("需要登入：由程式登入，次數另計；帳密不進入模型與紀錄", async () => {
    const w = await world({ tasks: [{ startConditions: member }] }), ai = await claude(steps(next, finish("completed"))), fake = fakeBrowser(shop(true)), result = await w.attempt(ai, fake.browser);
    expect(result.attempt).toMatchObject({ outcome: "completed", preparationActionCount: 4, actionCount: 1, startConditionCheck: { status: "met" } });
    const saved = await w.audit(result);
    expect(saved.actions.map((a) => [a.phase, a.kind, a.modelTurn])).toEqual([["preparation", "click", 0], ["preparation", "type_text", 0], ["preparation", "type_text", 0], ["preparation", "click", 0], ["task", "click", 2]]);
    expect(saved.evidence.filter((e) => e.phase === "task").map((e) => e.visibleText)).toEqual(["商品", "這裡是答案"]);
    const sent = JSON.stringify(ai.decisions);
    expect(sent).toContain("credentialField");
    for (const secret of ["demo-buyer", "FAKE-shop-password-1", "請先登入"]) expect(sent).not.toContain(secret);
  });

  test("登入失敗、沒有帳號、找不到登入入口、準備次數用完：都是條件不足，且不呼叫模型", async () => {
    const cases = [["credentials_rejected", shop(false), {}, {}], ["login_required", shop(true), { login: null }, {}], ["start_state_not_reached", stuck, {}, {}], ["start_state_not_reached", shop(true), {}, { maxPreparationActions: 2 }]] as const;
    await Promise.all(cases.map(async ([reason, script, options, limits]) => {
      const w = await world({ tasks: [{ startConditions: member }], limits, ...options }), ai = await claude(steps(next)), result = await w.attempt(ai, fakeBrowser(script).browser);
      expect(outcomeOf(result)).toEqual(["finished", reason, "blocked_precondition", reason, []]);
      expect(result.attempt.startConditionCheck.status).toBe("not_met");
      expect(result.attempt.outcomeMessage).toBe(result.attempt.startConditionCheck.message);
      expect(ai.requests).toHaveLength(0);
      await w.audit(result);
    }));
  });

  test("要求未登入，但畫面顯示已登入", async () => {
    const w = await world({ tasks: [{ startConditions: { login: "logged_out" } }] }), result = await w.attempt(await claude(steps(next)), fakeBrowser({ first: { text: "會員", elements: [["button", "登出"]] } }).browser);
    expect(result.attempt.outcomeReason).toBe("start_state_not_reached");
    await w.audit(result);
  });

  test("測修改版：只允許預覽位址，不登入", async () => {
    const target = { kind: "revision", revisionId: "rev_a", revisionNumber: 1, copyManifestSha256: "0".repeat(64), entryHtml: "index.html", previewOrigin: "http://127.0.0.1:4312" } as const;
    const w = await world({ target, tasks: [{}, { startConditions: member }] }), fake = fakeBrowser({ ...toDone, origin: target.previewOrigin });
    const result = await w.attempt(await claude(steps(next, finish("completed"))), fake.browser, { startUrl: `${target.previewOrigin}/index.html` });
    expect(result.attempt.outcome).toBe("completed");
    expect(fake.scopes).toMatchObject([{ origins: [target.previewOrigin], startUrl: `${target.previewOrigin}/index.html`, credential: null }]);
    const blocked = await w.attempt(await claude(steps(next)), async () => { throw new Error("不該開啟"); }, { task: 1 });
    expect(blocked.attempt).toMatchObject({ outcome: "blocked_precondition", outcomeReason: "login_required" });
  });

  test.each(["external_request", "local_request_missing", "site_link"] as const)("測修改版時遇到 %s：寫進紀錄；沒完成才需要複查", async (limit) => {
    const target = { kind: "revision", revisionId: "rev_a", revisionNumber: 1, copyManifestSha256: "0".repeat(64), entryHtml: "index.html", previewOrigin: "http://127.0.0.1:4312" } as const;
    const run = async (options: object, script: Script) => { const w = await world(options); return (await w.attempt(await claude(steps(next, finish("completed")), () => verdict([notMet("crt_0")])), fakeBrowser({ ...script, limits: [limit] }).browser)).attempt; };
    const stuck: Script = { ...toDone, act: () => ({ to: { text: "沒有反應" } }) };
    const [failed, completed, site] = await Promise.all([run({ target }, { ...stuck, origin: target.previewOrigin }), run({ target }, { ...toDone, origin: target.previewOrigin }), run({}, stuck)]);
    expect(failed).toMatchObject({ outcome: "not_completed", previewLimits: [limit], reviewReasons: ["preview_limited"] });
    expect(completed).toMatchObject({ outcome: "completed", previewLimits: [limit], reviewReasons: [] });
    expect(site).toMatchObject({ outcome: "not_completed", previewLimits: [], reviewReasons: [] }); // 測專案網址時沒有預覽限制
  });
});

/** RUL 的進展案例，實際經過任務迴圈重跑一次。 */
describe("evals/cases：無進展與操作上限", () => {
  const cases = evalCases("rules.json").filter((c) => c.rule === "progress_replay");
  test.for(cases.map((c) => [c.id, c.title, c] as const))("%s %s", async ([, , { input: { limit, threshold, steps: list }, expected }]) => {
    const labels = [...new Set(list.map(([key]: [string]) => key))] as string[], screen = (state: string): Screen => ({ text: `畫面 ${state}`, elements: labels.map((l) => ["button", l]) });
    const w = await world({ tasks: [{ maxActions: limit, noProgressLimit: threshold }] });
    let current = list[0][1] as string, waiting = "";
    const fake = fakeBrowser({
      first: screen(current), wait: () => ({ to: screen(current = waiting) }),
      act(_, now, n) {
        const [, before, after, note] = list[n - 1];
        expect(now.text).toBe(`畫面 ${before}`);
        if (after === null) return { unsettled: true };
        current = after;
        return note === "ambiguous" ? { noTarget: true, to: { ...screen(after), pixels: `${n}` } } : { to: screen(after), ...(note === "failed" && { fail: { status: "failed" as const, code: "target_disabled" as const } }) };
      },
    });
    const ai = await claude((view) => {
      if (view.turn === 1) return look;
      const step = list[fake.acted];
      if (!step) return finish("completed");
      if (step[1] !== current) { waiting = step[1]; return look; }
      const name = step[0] as string, target = { elementId: view.id(name), reason: "x" };
      if (step[3] === "ambiguous") return { name: "click", input: { elementId: null, x: 600, y: 600, clickCount: 1, reason: "x" } };
      if (name === "back") return { name: "navigate", input: { destination: "back", reason: "x" } };
      return name.startsWith("scroll") ? { name: "scroll", input: { ...target, direction: "down", amountPx: 100 * (fake.acted + 1) } } : press(view, name);
    }, () => verdict([]));
    const result = await w.attempt(ai, fake.browser);
    expect({ stop_after: expected.reason && result.attempt.actionCount, reason: expected.reason && result.attempt.stopReason }).toEqual(expected);
    if (!expected.reason) expect(result.attempt).toMatchObject({ actionCount: list.length, stopReason: "persona_claimed_completed" });
    await w.audit(result);
  });
});
