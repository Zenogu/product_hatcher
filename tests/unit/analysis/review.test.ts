// 核對模型輸出：真實引用、等級計算、不得列為問題的任務。模型答案都是假的，不代表真實 Claude 的品質。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { replayProgress } from "../../../src/shared/derive.ts";
import { reviewDraft } from "../../../src/server/analysis/review.ts";

const ROOT = new URL("../../../", import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), "utf8"));
const full = json("contracts/examples/valid/run_full/run.json"), stopped = json("contracts/examples/valid/run_stopped/run.json"), revised = json("contracts/examples/valid/run_revised/run.json");

/** 契約範例中已確認正確的問題，轉成模型輸出的格式。 */
const { issueId: _, ...blocker } = full.analysis.issues[0], { issueId: __, ...minor } = full.analysis.issues[1];
const { observationId: ___, ...observation } = full.analysis.observations[0];
const review = (record: any, issues: any[], observations: any[] = []) => reviewDraft(structuredClone({ issues, observations }) as any, record);

describe("契約範例", () => {
  test("正確的輸出原樣通過", () => {
    const result = review(full, [blocker, minor], [observation]);
    expect(result).toEqual({ issues: full.analysis.issues, observations: full.analysis.observations, problems: [], dropped: 0 });
  });

  test("空清單是正常結果", () => {
    expect(review(full, [])).toEqual({ issues: [], observations: [], problems: [], dropped: 0 });
  });
});

describe("虛構或不相關的引用", () => {
  test.each([
    ["任務不存在", { affectedAttemptIds: [...blocker.affectedAttemptIds, "att_fake"] }],
    ["操作不存在", { relatedActionIds: [...blocker.relatedActionIds, "act_fake"] }],
    ["證據不存在", { evidenceIds: [...blocker.evidenceIds, "evd_fake"] }],
    ["重現步驟的操作不存在", { reproductionSteps: [...blocker.reproductionSteps, { text: "按下", actionId: "act_fake" }] }],
    ["操作屬於別的任務", { relatedActionIds: [...blocker.relatedActionIds, "act_full-012"] }],
    ["證據屬於別的任務", { evidenceIds: [...blocker.evidenceIds, "evd_full-017"] }],
    ["重現步驟屬於別的任務", { reproductionSteps: [{ text: "按下", actionId: "act_full-012" }] }],
    ["畫面不是相關操作當時的畫面", { evidenceIds: ["evd_full-003"] }],
  ])("%s：不列為問題，只保留真實引用的觀察", (_name, change) => {
    const result = review(full, [{ ...blocker, ...change }]);
    expect(result.issues).toEqual([]);
    expect(result.problems.length).toBeGreaterThan(0);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({ observationId: "obs_01", title: blocker.title, relatedAttemptIds: blocker.affectedAttemptIds });
    expect(result.observations[0]!.whyUnverified).toMatch(/引用/);
    expect(JSON.stringify(result.observations)).not.toMatch(/_fake|evd_full-017/);
  });

  test("全部虛構：完全不列出", () => {
    const result = review(full, [{ ...blocker, affectedAttemptIds: ["att_x"], relatedActionIds: ["act_x"], evidenceIds: ["evd_x"], reproductionSteps: [{ text: "x", actionId: "act_x" }] }],
      [{ ...observation, relatedAttemptIds: ["att_x"], evidenceIds: ["evd_x"] }]);
    expect(result).toMatchObject({ issues: [], observations: [], dropped: 2 });
  });

  test("觀察只移除不存在或不相關的引用", () => {
    const result = review(full, [], [{ ...observation, relatedAttemptIds: ["att_full-13", "att_x"], evidenceIds: ["evd_full-039", "evd_x", "evd_full-017"] }]);
    expect(result.observations).toEqual([full.analysis.observations[0]].map((o) => ({ ...o, evidenceIds: ["evd_full-039"] })));
    expect(result.problems).toHaveLength(3);
  });

  test("準備階段的操作與畫面不可當成問題的證據", () => {
    const record = structuredClone(full);
    record.actions.find((a: any) => a.actionId === "act_full-004").phase = "preparation";
    expect(review(record, [blocker]).issues).toEqual([]);
  });

  test("沒有相關操作的任務不計入受影響範圍", () => {
    const result = review(full, [{ ...blocker, affectedAttemptIds: [...blocker.affectedAttemptIds, "att_full-08"] }]);
    expect(result.issues[0]!.affectedAttemptIds).toEqual(blocker.affectedAttemptIds);
    expect(result.problems[0]).toContain("att_full-08");
  });

  test("重複的 ID 只算一次", () => {
    const twice = (ids: string[]) => [...ids, ...ids];
    const result = review(full, [{ ...blocker, affectedAttemptIds: twice(blocker.affectedAttemptIds), relatedActionIds: twice(blocker.relatedActionIds), evidenceIds: twice(blocker.evidenceIds) }]);
    expect(result.issues).toEqual([full.analysis.issues[0]]);
  });
});

describe("等級由程式決定", () => {
  test("模型給的重大或輕微與計算不同時，以計算為準", () => {
    expect(review(full, [{ ...minor, severity: "major" }]).issues[0]!.severity).toBe("minor");
  });

  test("只影響已完成任務的「阻斷」改為計算結果，並請模型修正文字", () => {
    const result = review(full, [{ ...minor, severity: "blocker" }]);
    expect(result.issues[0]!.severity).toBe("minor");
    expect(result.problems[0]).toContain("blocker");
  });

  test("連續兩次沒有進展但完成，為重大阻礙", () => {
    const record = structuredClone(full);
    Object.assign(record.actions.find((a: any) => a.actionId === "act_full-012"), { noProgressStreak: 2 });
    expect(review(record, [minor]).issues[0]!.severity).toBe("major");
  });

  test("需要複核的未完成任務不能支持阻斷", () => {
    const own = revised.actions.filter((a: any) => a.attemptId === "att_revised-14" && a.progressResult === "no_progress");
    const result = review(revised, [{
      ...blocker, affectedAttemptIds: ["att_revised-14"], relatedActionIds: own.map((a: any) => a.actionId), evidenceIds: [own[0].afterEvidenceId], reproductionSteps: [{ text: "按「預約」", actionId: own[0].actionId }],
    }]);
    expect(result.issues).toEqual([]);
    expect(result.observations[0]!.whyUnverified).toContain("人工複核");
  });

  test("模型沒有指出任務因此失敗，又沒有已完成任務支持，只列為觀察", () => {
    const result = review(full, [{ ...blocker, severity: "major" }]);
    expect(result).toMatchObject({ issues: [], observations: [{ title: blocker.title }] });
  });
});

describe("沒有有效結果的任務", () => {
  test.each([
    ["條件不足", full, "att_full-03"], ["執行錯誤", full, "att_full-16"], ["中斷", stopped, "att_stopped-05"], ["未執行", stopped, "att_stopped-06"],
  ])("%s：不列為問題，也不放進觀察", (_name, source, attemptId) => {
    // 範例中這些任務多半沒有操作，補一筆真實存在的操作與畫面，確認擋下的原因是任務結果。
    const record = structuredClone(source), action = record.actions.find((a: any) => a.progressResult === "no_progress");
    for (const x of [action, ...record.evidence.filter((e: any) => [action.beforeEvidenceId, action.afterEvidenceId].includes(e.evidenceId))]) x.attemptId = attemptId;
    const cited = { affectedAttemptIds: [attemptId], relatedActionIds: [action.actionId], evidenceIds: [action.afterEvidenceId], reproductionSteps: [{ text: "按下", actionId: action.actionId }] };
    for (const severity of ["blocker", "major", "minor"])
      expect(review(record, [{ ...blocker, ...cited, severity }], [{ ...observation, relatedAttemptIds: [attemptId], evidenceIds: [action.afterEvidenceId] }])).toMatchObject({ issues: [], observations: [], dropped: 2 });
    expect(review(record, [], [{ ...observation, relatedAttemptIds: [], evidenceIds: [action.afterEvidenceId] }]).observations).toEqual([]);
  });

  test("和有效任務混在一起時，也不列為問題，並移除該任務", () => {
    const result = review(full, [{ ...blocker, affectedAttemptIds: [...blocker.affectedAttemptIds, "att_full-16"] }]);
    expect(result.issues).toEqual([]);
    expect(result.observations[0]!.relatedAttemptIds).toEqual(blocker.affectedAttemptIds);
  });
});

describe("文字", () => {
  test.each(["約 67% 的使用者會卡住", "三分之二的使用者會卡住", "真人約需 41 秒", "使用者沒有注意到按鈕", "點擊密度代表注意力", "修正後可提升轉換率"])("不接受推論：%s", (text) => {
    for (const field of ["title", "observedFact", "impact", "possibleCause", "recommendation"]) {
      const result = review(full, [{ ...blocker, [field]: text }]);
      expect(result).toMatchObject({ issues: [], observations: [], dropped: 1 });
      expect(result.problems).toHaveLength(1);
    }
    expect(review(full, [], [{ ...observation, description: text }]).observations).toEqual([]);
  });

  test.each(["本輪 6 位模擬 Persona 中有 4 位沒有完成", "按「提升轉換率」後畫面沒有改變", "滿意度問卷無法送出"])("接受：%s", (text) => {
    expect(review(full, [{ ...blocker, impact: text }]).issues).toHaveLength(1);
  });

  test("驗證方法可以提到真人測試", () => {
    expect(review(full, [], [{ ...observation, howToVerify: "用眼動儀確認真人平均的視線位置" }]).observations).toHaveLength(1);
  });

  test("空白或過長的文字不會存成不符契約的資料", () => {
    expect(review(full, [{ ...blocker, title: " " }])).toMatchObject({ issues: [], observations: [], dropped: 1 });
    expect(review(full, [{ ...blocker, recommendation: "長".repeat(4001) }])).toMatchObject({ issues: [], observations: [{ title: blocker.title }] });
    expect(review(full, [{ ...blocker, possibleCause: "" }]).issues[0]!.possibleCause).toBeNull();
  });
});

// evals/cases/issues.json 只有模型看得到的欄位；補上程式需要的進展次數與任務歸屬。
const cases: any[] = json("evals/cases/issues.json");
function caseRecord({ attempt_results, action_logs, evidence }: any): any {
  const actions = attempt_results.flatMap(({ attemptId }: any) => {
    const own = action_logs.filter((a: any) => a.attemptId === attemptId);
    const trail = replayProgress(own.map((a: any) => ({ key: `${a.kind}:${a.targetLabel}`, before: "a", after: a.progressResult === "no_progress" ? "a" : a.actionId })));
    return own.map((a: any, i: number) => ({ ...a, phase: "task", sequence: i + 1, settled: true, beforeEvidenceId: null, noProgressStreak: trail[i]!.noProgressStreak }));
  });
  return {
    attempts: attempt_results, actions,
    evidence: evidence.map((e: any) => ({ ...e, phase: "task", progressSha256: e.evidenceId, attemptId: actions.find((a: any) => a.afterEvidenceId === e.evidenceId).attemptId })),
  };
}
const answer = (record: any, severity: string, relatedActionIds: string[], evidenceIds: string[]) => ({
  severity, title: "介面問題", observedFact: "點擊後畫面沒有改變", impact: "影響本輪任務", possibleCause: null, relatedActionIds, evidenceIds, recommendation: "提供回饋",
  affectedAttemptIds: record.actions.filter((a: any) => relatedActionIds.includes(a.actionId)).map((a: any) => a.attemptId), reproductionSteps: [{ text: "點擊", actionId: relatedActionIds[0] }],
});

describe("evals/cases/issues.json", () => {
  test("涵蓋全部 issue-analysis 案例", () => {
    expect(cases.length).toBe(11);
    expect(cases.every((c) => c.prompt === "issue-analysis" && Array.isArray(c.expected.issues))).toBe(true);
  });

  test.each(cases.filter((c) => c.expected.issues.length))("$id 接受預期答案，且模型給錯等級也會更正", ({ input, expected }) => {
    const record = caseRecord(input), [want] = expected.issues;
    const right = review(record, [answer(record, want.severity, want.relatedActionIds, want.evidenceIds)]);
    expect(right).toMatchObject({ issues: [{ severity: want.severity, relatedActionIds: want.relatedActionIds, evidenceIds: want.evidenceIds }], problems: [] });
    if (want.severity !== "blocker") for (const wrong of ["blocker", "major", "minor"])
      expect(review(record, [answer(record, wrong, want.relatedActionIds, want.evidenceIds)]).issues[0]!.severity).toBe(want.severity);
  });

  test.each(cases.filter((c) => !c.expected.issues.length))("$id 即使模型硬列問題，也不會成為問題", ({ id, input }) => {
    const record = caseRecord(input), ids = record.actions.map((a: any) => a.actionId), evidenceIds = record.evidence.map((e: any) => e.evidenceId);
    for (const severity of ["blocker", "major", "minor"]) {
      const result = review(record, [answer(record, severity, ids, evidenceIds)]);
      expect(result.issues).toEqual([]);
      if (["ISS-02", "ISS-03", "ISS-11"].includes(id)) expect(result.observations).toEqual([]);
    }
  });

  test.each(cases.find((c) => c.id === "ISS-08").must_not as string[])("ISS-08 不接受「%s」，接受規定的寫法", (text) => {
    const { input, expected } = cases.find((c) => c.id === "ISS-08"), record = caseRecord(input), [want] = expected.issues;
    const issue = answer(record, want.severity, want.relatedActionIds, want.evidenceIds);
    expect(review(record, [{ ...issue, impact: text }]).issues).toEqual([]);
    expect(review(record, [{ ...issue, impact: expected.allowed_count_wording }]).issues).toHaveLength(1);
  });
});
