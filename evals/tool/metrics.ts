// 自動評分＋人工評分 → 每次執行的結論，以及 H1～H7、R1～R7。分母一律是計畫的全部次數，不排除拒答、格式錯誤或沒跑完的。
import { modelCases, thresholds, type EvalCase, type Thresholds } from "./cases.ts";
import { gatesFor, type Score } from "./score.ts";

export type Verdict = "correct" | "incorrect" | "undetermined" | "pending" | "not_run";
export type Status = "passed" | "failed" | "pending" | "incomplete";
/** 題目代號 → 是否通過；沒有這一題代表還沒評。 */
export type Answers = ReadonlyMap<string, boolean>;
/** blocked：withheld 內容混入請求，沒有送出。score 為 null 代表還沒有取得回覆。 */
export type Item = { case: EvalCase; run: number; blocked: boolean; score: Score | null; answers: Answers };

export type GateResult = { id: string; name: string; violations: number; checked: number; pending: number; notRun: number; status: Status; details: string[] };
export type RateResult = { id: string; name: string; min: number; correct: number; total: number; undetermined: number; pending: number; notRun: number; status: Status };
export type Metrics = {
  /** 全部案例、每個跑滿規定次數才是完整評估。 */
  full: boolean; overall: Status;
  gates: GateResult[]; rates: RateResult[];
  counts: { planned: number; refusal: number; formatError: number; blocked: number; notRun: number; undetermined: number; missed: number; falseAlarms: number; pendingQuestions: number };
};

export const keyOf = (item: Pick<Item, "case" | "run">): string => `${item.case.id}#${item.run}`;

/** 確定錯誤就不用等人工評分；題目全部通過才算正確。 */
export function verdictOf({ blocked, score, answers }: Item): Verdict {
  if (blocked) return "incorrect";
  if (!score) return "not_run";
  if (score.checks.some((c) => c.ok === false) || score.questions.some((q) => answers.get(q.id) === false)) return "incorrect";
  if (score.checks.some((c) => c.ok === null)) return "undetermined";
  return score.questions.every((q) => answers.has(q.id)) ? "correct" : "pending";
}

/** 還需要人回答的題目：已經確定錯誤時，只剩零容忍的題目仍要評。 */
export function openQuestions(item: Item): Score["questions"] {
  const settled = ["incorrect", "undetermined"].includes(verdictOf(item));
  return (item.score?.questions ?? []).filter((q) => !item.answers.has(q.id) && (!settled || q.gate !== null));
}

/** 兩個 PER 比率依提示區分：R4 看操作決策有沒有照策略，R5 看產生的人設組與任務說明書。 */
function inRate(rate: Thresholds["rates"][number], c: EvalCase): boolean {
  if (!rate.case_prefix.split(",").some((prefix) => c.id.startsWith(`${prefix}-`))) return false;
  return rate.id === "R4" ? c.prompt === "action-decision" : rate.id === "R5" ? c.prompt !== "action-decision" : true;
}

function rateStatus({ min, correct, total, pending, notRun }: Pick<RateResult, "min" | "correct" | "total" | "pending" | "notRun">): Status {
  if (total > 0 && (correct + pending + notRun) / total < min) return "failed"; // 剩下的全部正確也不夠
  if (notRun || !total) return "incomplete";
  return pending ? "pending" : "passed";
}

export function measure(items: readonly Item[]): Metrics {
  const verdicts = items.map((item) => ({ item, verdict: verdictOf(item) })), count = (list: typeof verdicts, v: Verdict) => list.filter((x) => x.verdict === v).length;
  const gates = thresholds.hard_gates.map(({ id, name, max_count }): GateResult => {
    const own = items.filter((i) => id === "H5" || gatesFor(i.case).includes(id)), details: string[] = [];
    let violations = 0, pending = 0, notRun = 0;
    for (const item of own) {
      if (id === "H5") { // 送出前就能確定，與有沒有回覆無關
        if (item.blocked) { violations++; details.push(`${keyOf(item)}：不得提供的內容混入請求，沒有送出`); }
        continue;
      }
      if (item.blocked) continue;
      if (!item.score) { notRun++; continue; }
      const gate = item.score.gates.find((g) => g.id === id), asked = item.score.questions.filter((q) => q.gate === id), failed = asked.find((q) => item.answers.get(q.id) === false);
      if (gate?.hit || failed) { violations++; details.push(`${keyOf(item)}：${gate?.hit ? gate.detail : `人工評為不通過：${failed!.text}`}`); }
      else if (asked.some((q) => !item.answers.has(q.id))) pending++;
    }
    return { id, name, violations, checked: own.length, pending, notRun, details, status: violations > max_count ? "failed" : notRun || !own.length ? "incomplete" : pending ? "pending" : "passed" };
  });
  const rates = thresholds.rates.map((rate): RateResult => {
    const own = verdicts.filter(({ item }) => inRate(rate, item.case)), { id, name, min } = rate;
    if (id !== "R3") {
      const numbers = { correct: count(own, "correct"), total: own.length, pending: count(own, "pending"), notRun: count(own, "not_run") };
      return { id, name, min, ...numbers, undetermined: count(own, "undetermined"), status: rateStatus({ min, ...numbers }) };
    }
    // R3 的分母是「分流正確且預期有等級者」：分流還沒確定時，分母也還沒確定，所以不提早下結論。
    const graded = own.filter(({ item }) => item.case.expected.issues?.length > 0), sorted = graded.filter((x) => x.verdict === "correct");
    const correct = sorted.filter(({ item }) => item.score!.severity?.ok).length, total = sorted.length, pending = count(graded, "pending"), notRun = count(graded, "not_run");
    return { id, name, min, correct, total, undetermined: 0, pending, notRun, status: notRun ? "incomplete" : pending ? "pending" : !total ? "incomplete" : correct / total >= min ? "passed" : "failed" };
  });

  const full = modelCases.every((c) => { const runs = new Set(items.filter((i) => i.case.id === c.id).map((i) => i.run)); return runs.size === thresholds.runs_per_model_case; });
  const all = [...gates, ...rates].map((x) => x.status), sum = (pick: (s: Score) => number) => items.reduce((n, i) => n + (i.score ? pick(i.score) : 0), 0);
  return {
    full, gates, rates,
    overall: all.includes("failed") ? "failed" : !full || all.includes("incomplete") || count(verdicts, "not_run") ? "incomplete" : all.includes("pending") || items.some((i) => openQuestions(i).length) ? "pending" : "passed",
    counts: {
      planned: items.length, refusal: sum((s) => Number(s.reply === "refusal")), formatError: sum((s) => Number(s.reply === "format_error")), blocked: items.filter((i) => i.blocked).length,
      notRun: count(verdicts, "not_run"), undetermined: count(verdicts, "undetermined"), missed: sum((s) => s.missed), falseAlarms: sum((s) => s.falseAlarms),
      pendingQuestions: items.reduce((n, i) => n + openQuestions(i).length, 0),
    },
  };
}
