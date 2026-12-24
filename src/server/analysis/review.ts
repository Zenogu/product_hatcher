// 核對模型輸出：引用必須真實且互相對應，等級由程式計算；不符的不列為問題，也不補造。
import { validator } from "../../shared/contracts.ts";
import { friction, frictionLevel } from "../../shared/derive.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { Issue, Observation } from "../../shared/generated/analysis.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { Analysis as Draft } from "../../shared/generated/model-outputs.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import type { RunRecord } from "./record.ts";

export type Review = {
  issues: Issue[];
  observations: Observation[];
  /** 給模型修正用的說明；空陣列代表全部通過。 */
  problems: string[];
  /** 完全沒有列出的項目數。 */
  dropped: number;
};

const isIssue = validator<Issue>("analysis.schema.json#/$defs/issue"), isObservation = validator<Observation>("analysis.schema.json#/$defs/observation");

/** 條件不足、執行錯誤、中斷與未執行的任務不能支持問題，也不列入待驗證觀察。 */
export const canSupportIssue = (a: Pick<TaskAttempt, "scheduleStatus" | "outcome">): boolean =>
  a.scheduleStatus === "finished" && (a.outcome === "completed" || a.outcome === "not_completed");

// docs/ai/issue-classification.md 第 5 節禁止的推論。引號內是畫面原文，不檢查。
const FORBIDDEN = [
  /(\d|[０-９])\s*[%％]\s*的?\s*(真實|實際)?(使用者|用戶|真人|訪客|人)/, /(成|分之[一二三四五六七八九十]+)的?(使用者|用戶|真人|訪客)/,
  /注意力|視線/, /(使用者|用戶|真人|人們)(都|也)?(沒有|沒|不會|未)注意到/, /真人(平均|大約|約|通常|會|也會|需要|感到|覺得)/,
  /(提高|提升|降低|影響|預測|增加|減少)[^，。；]{0,6}(轉換率|滿意度)/,
];
export const overclaims = (...texts: (string | null)[]) => texts.some((text) => text !== null && FORBIDDEN.some((pattern) => pattern.test(text.replace(/「[^」]*」/g, "「」"))));

const unique = (ids: string[]) => [...new Set(ids)];
const number = (n: number) => String(n).padStart(2, "0");

export function reviewDraft(draft: Draft, { attempts, actions, evidence }: Pick<RunRecord, "attempts" | "actions" | "evidence">): Review {
  const attemptById = new Map(attempts.map((a) => [a.attemptId, a]));
  const actionById = new Map(actions.filter((a) => a.phase === "task").map((a) => [a.actionId, a]));
  const screenById = new Map(evidence.filter((e) => e.phase === "task").map((e) => [e.evidenceId, e]));
  const evidenceById = new Map<string | null, Evidence>(evidence.map((e) => [e.evidenceId, e]));
  const review: Review = { issues: [], observations: [], problems: [], dropped: 0 };

  function addObservation(value: Omit<Observation, "observationId">): boolean {
    const observation = { observationId: `obs_${number(review.observations.length + 1)}`, ...value };
    if (!isObservation(observation)) return false;
    review.observations.push(observation);
    return true;
  }

  /** 「阻斷」需要模型指出它造成任務失敗，並有不需複核的未完成任務；其餘等級只看已完成任務的多餘操作（規則 R12）。 */
  function severityOf(claimed: Issue["severity"], affected: TaskAttempt[], related: ActionEvent[]): Issue["severity"] | null {
    if (claimed === "blocker" && affected.some((a) => a.outcome === "not_completed" && !a.reviewReasons.length)) return "blocker";
    const levels = affected.filter((a) => a.outcome === "completed").map(({ attemptId }) => {
      const all = actions.filter((x) => x.attemptId === attemptId && x.phase === "task").sort((x, y) => x.sequence - y.sequence);
      return frictionLevel(friction(related.filter((x) => x.attemptId === attemptId), all, evidenceById));
    });
    return levels.includes("major") ? "major" : levels.includes("minor") ? "minor" : null;
  }

  for (const [index, item] of draft.issues.entries()) {
    const tell = (text: string) => review.problems.push(`issues[${index}]：${text}`);
    // 任何一個原因成立，就不列為問題。文字會顯示在 whyUnverified。
    const reasons = new Set<string>();
    const reject = (reason: string, text: string) => { reasons.add(reason); tell(text); };
    const wrongReference = "AI 引用的任務、操作或畫面有一部分與紀錄不符，已移除不符的引用，無法確認這段描述。";

    const claimed = unique(item.affectedAttemptIds);
    for (const id of claimed) {
      const attempt = attemptById.get(id);
      if (!attempt) reject(wrongReference, `affectedAttemptIds 的 ${JSON.stringify(id)} 不存在`);
      else if (!canSupportIssue(attempt)) reject("部分相關任務沒有有效結果，不能用來支持問題。", `${id} 是條件不足、執行錯誤、中斷或未執行的任務，不能支持問題`);
    }
    const eligible = claimed.flatMap((id) => attemptById.get(id) ?? []).filter(canSupportIssue);
    const owned = <T extends { attemptId: string }>(field: string, id: string, known: ReadonlyMap<string, T>): T[] => {
      const found = known.get(id);
      if (found && eligible.some((a) => a.attemptId === found.attemptId)) return [found];
      reject(wrongReference, `${field} 的 ${JSON.stringify(id)} ${found ? "不屬於受影響的任務" : "不存在"}`);
      return [];
    };
    const related = unique(item.relatedActionIds).flatMap((id) => owned("relatedActionIds", id, actionById));
    const screens = unique(item.evidenceIds).flatMap((id) => owned("evidenceIds", id, screenById));
    const steps = item.reproductionSteps.filter((step) => owned("reproductionSteps", step.actionId, actionById).length);

    // 沒有相關操作的任務看不出受影響，不計入受影響範圍。
    const affected = eligible.filter((a) => related.some((x) => x.attemptId === a.attemptId));
    for (const a of eligible) if (!affected.includes(a)) tell(`relatedActionIds 沒有 ${a.attemptId} 的操作，請補上或移除這個任務`);
    const inScope = (id: string | undefined) => affected.some((a) => a.attemptId === id);
    const shown = screens.filter((e) => inScope(e.attemptId)), told = steps.filter((s) => inScope(actionById.get(s.actionId)?.attemptId));
    if (!shown.some((e) => related.some((a) => a.beforeEvidenceId === e.evidenceId || a.afterEvidenceId === e.evidenceId)))
      reject("引用的畫面不是相關操作當時的畫面，無法互相印證。", "evidenceIds 沒有任何一個是 relatedActionIds 操作當時的畫面");

    const severity = severityOf(item.severity, affected, related);
    if (!severity) reject(eligible.some((a) => a.reviewReasons.length) ? "相關任務的結果需要人工複核，還不能確定是介面造成。" : "紀錄中的操作不足以判定影響程度。", "引用的任務與操作不足以支持任何等級，請改列為待驗證觀察");
    else if (item.severity === "blocker" && severity !== "blocker") tell(`引用的任務不能支持 blocker，依操作計算為 ${severity}`);
    const overclaimed = overclaims(item.title, item.observedFact, item.impact, item.possibleCause, item.recommendation, ...item.reproductionSteps.map((s) => s.text));
    if (overclaimed) reject("", "文字推論了真人的比例、注意力、感受、時間或轉換率，請只寫本輪模擬測試的紀錄");

    if (!reasons.size && severity) {
      const issue = {
        issueId: `iss_${number(review.issues.length + 1)}`, severity, title: item.title, observedFact: item.observedFact, impact: item.impact, possibleCause: item.possibleCause?.trim() ? item.possibleCause : null,
        affectedAttemptIds: affected.map((a) => a.attemptId), relatedActionIds: related.map((a) => a.actionId), reproductionSteps: told.map(({ text, actionId }) => ({ text, actionId })),
        evidenceIds: shown.map((e) => e.evidenceId), recommendation: item.recommendation,
      };
      if (isIssue(issue)) { review.issues.push(issue); continue; }
      reject("內容格式不完整，無法列為問題。", "文字空白、過長，或缺少受影響任務的重現步驟");
    }
    // 還有真實紀錄可以對照的，降為待驗證觀察；其餘不列出。
    const kept = !overclaimed && related.length + screens.length > 0 && addObservation({
      title: item.title, description: item.observedFact, whyUnverified: [...reasons].join(""), howToVerify: "對照相關任務的操作紀錄與畫面，或用相同任務再測一次，確認是否再次發生。",
      relatedAttemptIds: eligible.map((a) => a.attemptId), evidenceIds: screens.map((e) => e.evidenceId),
    });
    if (!kept) review.dropped++;
  }

  for (const [index, item] of draft.observations.entries()) {
    const tell = (text: string) => review.problems.push(`observations[${index}]：${text}`);
    const claimed = unique(item.relatedAttemptIds), cited = unique(item.evidenceIds);
    for (const id of claimed) if (!attemptById.has(id)) tell(`relatedAttemptIds 的 ${JSON.stringify(id)} 不存在`);
    const relatedAttemptIds = claimed.filter((id) => { const a = attemptById.get(id); return a && canSupportIssue(a); });
    const evidenceIds = cited.filter((id) => {
      const screen = screenById.get(id), attempt = screen && attemptById.get(screen.attemptId);
      if (!screen || (claimed.length && !claimed.includes(screen.attemptId))) tell(`evidenceIds 的 ${JSON.stringify(id)} ${screen ? "不屬於相關的任務" : "不存在"}`);
      return attempt && canSupportIssue(attempt) && (!claimed.length || claimed.includes(attempt.attemptId));
    });
    const overclaimed = overclaims(item.title, item.description);
    if (overclaimed) tell("文字推論了真人的比例、注意力、感受、時間或轉換率，請只寫本輪模擬測試的紀錄");
    const unsupported = claimed.length + cited.length > 0 && relatedAttemptIds.length + evidenceIds.length === 0;
    const { title, description, whyUnverified, howToVerify } = item;
    if (overclaimed || unsupported || !addObservation({ title, description, whyUnverified, howToVerify, relatedAttemptIds, evidenceIds })) {
      if (!overclaimed && !unsupported) tell("文字空白或過長");
      review.dropped++;
    }
  }
  return review;
}
