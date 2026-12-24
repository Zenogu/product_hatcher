// 整輪測試用的假 Claude：照固定步驟操作示範站的圖書館，判定與分析只引用請求裡真的有的紀錄。沒有使用真實 Claude。
type Call = { name: string; input: Record<string, unknown> };
type Seen = { elementId: string; role: string; visibleLabel: string | null }[];
const reason = "依畫面操作";
const click = (label: string) => (seen: Seen): Call => {
  const target = seen.find((e) => e.visibleLabel?.trim() === label);
  if (!target) throw new Error(`畫面上沒有「${label}」：${seen.map((e) => e.visibleLabel).join("、")}`);
  return { name: "click", input: { elementId: target.elementId, x: null, y: null, clickCount: 1, reason } };
};
const scroll = (): Call => ({ name: "scroll", input: { elementId: null, direction: "down", amountPx: 500, reason } });
const DONE: Call = { name: "finish_task", input: { claim: "completed", explanation: "畫面上看到了" } };

/** 每個任務最多兩次操作。第二個任務停在館藏查詢就自稱完成，所以全部是「未完成」。 */
const TASKS = [
  { name: "查週六關門時間", goal: "這個星期六下午想去圖書館，確認當天幾點關門。", check: "visible_text", expected: "星期六　09:00 至 17:30", steps: [click("服務資訊"), scroll] },
  { name: "看一本書的介紹", goal: "朋友推薦了一本書，看看它在講什麼。", check: "visible_text", expected: "內容簡介", steps: [click("館藏查詢")] },
  { name: "查說故事日期", goal: "想帶孩子去聽故事，查出下一次的日期和時間。", check: "semantic", expected: null, steps: [click("最新消息")] },
];
export const libraryTasks = () => ({
  tasks: TASKS.map(({ name, goal, check, expected }) => ({
    name, goal, availableData: [], session: "fresh", login: "not_required", requiredData: [], prerequisiteTaskNumbers: [],
    successCriteria: [{ description: "畫面上看得到答案", check, expected }], allowedScopeDescription: "只在圖書館網站內操作。", stopBoundaries: [], missingConditionHandling: "標示為條件不足。",
  })),
  missingConditions: [], leakRisks: [],
});

/** 提示把每份資料放在單獨一行 JSON。 */
const rows = (text: string, firstKey: string): any[] => JSON.parse(text.split("\n").find((line) => line.startsWith(`[{"${firstKey}"`)) ?? "[]");

export const isDecision = (body: any): boolean => Boolean(body.tools);
/** 這次請求是同一個任務的第幾回合，從 1 開始。 */
export const turnOf = (body: any): number => body.messages.filter((m: any) => m.role === "assistant").length + 1;

export function decide(body: any): Call {
  const turn = turnOf(body), text = JSON.stringify([body.system, body.messages[0]]), task = TASKS.find((t) => text.includes(t.goal));
  if (!task) throw new Error("不認得的任務");
  if (turn === 1) return { name: "wait_and_observe", input: { reason: "先看畫面" } };
  const results = body.messages.slice(1).filter((m: any) => m.role === "user").map((m: any) => JSON.parse(m.content[0].content[0].text));
  return task.steps[turn - 2]?.(results.findLast((r: any) => r.observation).observation.elements) ?? DONE;
}

const kindOf = (body: any): string => JSON.stringify(body.output_config.format.schema);
export const isJudgment = (body: any): boolean => kindOf(body).includes("blockedRationale");
export function judge(body: any) {
  const text: string = body.messages[0].content[0].text, shown = rows(text, "evidenceId").at(-1);
  // 條件都由程式核對、但沒有達成時也會送來，只問是不是缺少前置條件；契約仍要求至少一條，程式會忽略它。
  const criteria = rows(text, "criterionId").map(({ criterionId }) => ({ criterionId, verdict: "met", rationale: "畫面列出說故事時間的日期。", quote: "1 月 16 日（星期六）上午 10:30", evidenceIds: [shown.evidenceId] }));
  const none = { criterionId: "crt_none", verdict: "not_met", rationale: "沒有要核對的條件。", quote: null, evidenceIds: [] };
  return { criteria: criteria.length ? criteria : [none], blockedReason: null, blockedRationale: null, blockedEvidenceIds: [] };
}

export const isAnalysis = (body: any): boolean => kindOf(body).includes("reproductionSteps");
export const ISSUE = "館藏查詢頁看不到書籍介紹的入口";
export function analyze(body: any) {
  const text: string = body.messages[0].content[0].text, failed = rows(text, "attemptId").filter((a) => a.outcome === "not_completed").map((a) => a.attemptId);
  const actions = rows(text, "actionId").filter((a) => failed.includes(a.attemptId));
  return {
    issues: [{
      severity: "blocker", title: ISSUE, observedFact: "點擊「館藏查詢」之後，畫面只有搜尋欄。", impact: "沒有看到內容簡介。", possibleCause: null, recommendation: "在館藏查詢頁列出推薦書籍。",
      affectedAttemptIds: failed, relatedActionIds: actions.map((a) => a.actionId), reproductionSteps: actions.map((a) => ({ text: "點擊「館藏查詢」", actionId: a.actionId })), evidenceIds: actions.map((a) => a.afterEvidenceId),
    }],
    observations: [],
  };
}
