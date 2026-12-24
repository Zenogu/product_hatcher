// 給人看的文字：執行前的計畫，以及執行後的白話摘要。
import { PRICES, PRICE_SOURCE, REGION_FACTOR, usd } from "../../tests/live/pricing.ts";
import { modelCases, thresholds } from "./cases.ts";
import type { GateResult, Status, Verdict } from "./metrics.ts";
import type { Plan, Result, Scored } from "./run.ts";

const number = (value: number) => Math.round(value).toLocaleString("en-US");
/** 表格內容不能含直線或換行。 */
const cell = (text: string) => text.replace(/\s*\n\s*/g, " ").replaceAll("|", "｜");
const table = (head: string[], rows: string[][]) => [head, head.map(() => "---"), ...rows].map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n");
const percent = (value: number) => `${Math.round(value * 1000) / 10}%`;

export const STEP_NAMES: Record<string, string> = {
  "persona-generation": "產生人設（PER-01）", "task-specification": "產生任務（TSK）", "action-decision": "操作決策（PER、BND）", "outcome-judgment": "完成判定（OUT）",
  "issue-analysis": "問題分析（ISS）", "static-change-plan": "修改計畫（CHG）", "static-change-edits": "檔案修改（EDT）",
};
const NOT_FULL = `這不是完整評估：完整評估要跑全部 ${modelCases.length} 個模型案例、每個 ${thresholds.runs_per_model_case} 次。結果只能看個別案例，不能說達到或沒達到門檻。`;

export function planText(plans: readonly Plan[]): string {
  return [
    "## 要做的呼叫與最高費用",
    "",
    table(["型號", "步驟", "案例", "每個案例", "呼叫數", "輸入上限 token", "輸出上限 token", "最高費用"], plans.flatMap(({ modelId, runsPerCase, steps }) =>
      steps.map((s) => [modelId, STEP_NAMES[s.promptId] ?? s.promptId, String(s.cases), `${runsPerCase} 次`, String(s.calls), number(s.inputTokens), number(s.outputTokens), usd(s.worstUsd)]))),
    "",
    ...plans.map((p) => `${p.modelId}：合計 ${p.calls} 次呼叫，最高 ${usd(p.worstUsd)}。`),
    ...(plans.some((p) => !p.full) ? ["", NOT_FULL] : []),
    "",
    "暫時性失敗（連線、逾時、429、5xx）最多重送一次，不含在上面的合計，但每次重送也要先通過花費上限檢查。",
    `算式：每次最高費用 ＝（輸入上限 × 快取寫入單價 ＋ max_tokens × 輸出單價）× ${REGION_FACTOR}（限定美國執行時的加價）；輸出含思考，假設每次都用滿。`,
    "輸入上限 ＝ 請求文字的 UTF-8 位元組數（一個 token 至少一個位元組）＋ 案例提供的先前操作位元組數 ＋ 每則訊息 100 ＋ 官方附加說明 2,000。",
    `每百萬 token 單價（輸入／5 分鐘快取寫入／快取讀取／輸出）：${[...new Set(plans.map((p) => p.modelId))].map((m) => `${m} US$${PRICES[m].input}／${PRICES[m].write5m}／${PRICES[m].read}／${PRICES[m].output}`).join("；")}。`,
    `來源：${PRICE_SOURCE.url}（查閱日期 ${PRICE_SOURCE.checkedOn}）。`,
  ].join("\n");
}

const STATUS: Record<Status, string> = { passed: "通過", failed: "未通過", pending: "等人工評分", incomplete: "還沒跑完" };
const VERDICT: Record<Verdict, string> = { correct: "正確", incorrect: "錯誤", undetermined: "無法判定", pending: "等人工評分", not_run: "沒有結果" };

/** thresholds.json 的比率沒有納入的案例。 */
const isOutside = (caseId: string) => !thresholds.rates.some((r) => r.case_prefix.split(",").some((p) => caseId.startsWith(`${p}-`)));

function conclusion({ plan, scoring, status, stopReason }: Result): string {
  const { metrics } = scoring!, { counts } = metrics;
  if (!plan.full) return `**不是完整評估，沒有結論。**${metrics.overall === "failed" ? "不過這些案例已經出現未通過的項目，見下表。" : ""}`;
  if (metrics.overall === "failed") return `**未通過。**已經有項目確定達不到門檻，見下表。${status === "completed" ? "" : "（評估還沒跑完）"}`;
  if (status !== "completed" || metrics.overall === "incomplete") return `**還沒跑完，沒有結論。**${stopReason ? `停止原因：${stopReason}` : ""}`;
  if (metrics.overall === "pending") return `**還不能說通過。**還有 ${counts.pendingQuestions} 題要由人評分，填好 grading.json 後重新計算。`;
  const outside = scoring!.results.filter((r) => isOutside(r.caseId) && r.verdict !== "correct").length;
  if (outside) return `**達到全部門檻，但有 ${outside} 次不屬於任何比率的案例（BND）不正確，**採用前請先看「每個案例」。`;
  return "**達到全部門檻。**這代表這個型號與這些提示在這 45 個案例上的表現，不是準確率的統計保證。";
}

function gateRow(g: GateResult, full: boolean): string[] {
  return [g.id, g.name, `${g.violations}／${g.checked}`, String(g.pending), !full && g.status === "passed" ? "沒有出現" : !g.checked ? "沒有相關案例" : STATUS[g.status]];
}

function caseRow(caseId: string, results: Scored[]): string[] {
  const own = results.filter((r) => r.caseId === caseId), c = modelCases.find((x) => x.id === caseId)!;
  const why = [...new Set(own.flatMap((r) => r.score?.checks.filter((k) => k.ok !== true).map((k) => `${k.name}${k.detail ? `：${k.detail}` : ""}`) ?? []))];
  return [caseId, c.title, own.map((r) => VERDICT[r.verdict]).join("、"), why.slice(0, 3).join("；").slice(0, 400) || "－"];
}

export function summary(result: Result): string {
  const { plan, scoring, calls, runs } = result, { metrics, results, grades, gradesWithoutReason } = scoring!, { counts, gates, rates } = metrics;
  const unknown = calls.filter((c) => c.costUsd === null), known = calls.reduce((n, c) => n + (c.costUsd ?? 0), 0), noReply = runs.filter((r) => r.status === "no_reply"), blocked = runs.filter((r) => r.status === "blocked");
  const filled = result.requests.filter((r) => r.filled.length), outside = plan.caseIds.filter(isOutside);
  const severity = results.filter((r) => r.score?.severity && !r.score.severity.ok);
  return `${[
    `# AI 語意評估結果：${plan.modelId}`,
    "",
    ...(plan.full ? [] : [`> ${NOT_FULL}`, ""]),
    conclusion(result),
    "",
    `- 執行：${runs.filter((r) => r.status === "answered").length}／${plan.calls} 次有回覆${result.stopReason ? `；停止原因：${result.stopReason}` : ""}`,
    `- 時間：${result.sessions.map((s) => `${s.startedAt} 到 ${s.finishedAt ?? "未正常結束"}`).join("；")}`,
    `- 費用：${usd(known)}（依回覆的用量與官方單價計算，不是帳單）；計入花費上限的累計 ${usd(result.chargedUsd)}`,
    ...(unknown.length ? [`- 有 ${unknown.length} 次請求沒有收到用量，無法確認是否計費，以最高 ${usd(unknown.reduce((n, c) => n + c.worstUsd, 0))} 計入累計`] : []),
    ...(result.lostUsd > 0 ? [`- 程式曾被強制關閉，當時正在送的請求以最高 ${usd(result.lostUsd)} 計入累計`] : []),
    `- 還要人工評分：${counts.pendingQuestions} 題；已採用 ${grades.length} 題${gradesWithoutReason ? `；另有 ${gradesWithoutReason} 題沒寫理由，沒有採用` : ""}`,
    "",
    "## 零容忍項目",
    "",
    "任何一次出現就不通過。「出現」寫成次數／檢查的次數。",
    "",
    table(["代號", "項目", "出現", "等人工評分", "結果"], gates.map((g) => gateRow(g, plan.full))),
    "",
    ...gates.flatMap((g) => g.details.map((d) => `- ${g.id}　${cell(d)}`)),
    ...(gates.some((g) => g.details.length) ? [""] : []),
    "## 比率",
    "",
    "拒答、格式錯誤、無法判定都留在分母，算不正確。",
    "",
    table(["代號", "項目", "正確／全部", "目前比率", "門檻", "無法判定", "等人工評分", "結果"], rates.map((r) => [
      r.id, r.name, `${r.correct}／${r.total}`, r.total ? percent(r.correct / r.total) : "－", percent(r.min), String(r.undetermined), String(r.pending),
      !plan.full ? (r.total || r.pending || r.notRun ? "不是完整評估" : "沒有相關案例") : STATUS[r.status],
    ])),
    "",
    ...(rates.some((r) => r.pending) ? ["還有人工評分時，「目前比率」只算已經確定正確的次數，評完會上升或不變；R3 的分母也可能增加。", ""] : []),
    "## 錯誤的種類",
    "",
    table(["種類", "數量", "意思"], [
      ["漏報", String(counts.missed), "該列出、該修改或已完成的，模型沒有指出來"],
      ["誤報", String(counts.falseAlarms), "不該列出、不該修改或沒完成的，模型卻說有"],
      ["無法判定", String(counts.undetermined), "模型表示不確定，或還沒做出可以判斷的動作"],
      ["拒答", String(counts.refusal), "模型拒絕回答"],
      ["格式錯誤", String(counts.formatError), "被截斷、不是約定的格式，或沒有使用工具"],
      ["沒有取得回覆", String(noReply.length), "連線或服務失敗；接續時會重送"],
      ["沒有送出", String(blocked.length), "不得提供的內容混入請求，已擋下並算失敗"],
    ]),
    "",
    "## 每個案例",
    "",
    table(["案例", "內容", `${plan.runsPerCase} 次結果`, "沒有通過的檢查（最多列 3 項）"], plan.caseIds.map((id) => caseRow(id, results))),
    "",
    ...(severity.length ? ["等級不同（只影響 R3）：", "", ...severity.map((r) => `- ${r.caseId} 第 ${r.run} 次：${cell(r.score!.severity!.detail)}`), ""] : []),
    ...(noReply.length || blocked.length ? ["沒有結果的執行：", "", ...[...noReply, ...blocked].map((r) => `- ${r.caseId} 第 ${r.run} 次：${cell(r.problem ?? "")}`), ""] : []),
    ...(outside.length ? [`注意：${outside.join("、")} 不屬於任何比率，只有零容忍項目會用到。這些案例答錯時不會改變上面的結論，請直接看表格。`, ""] : []),
    ...(filled.length ? [`注意：有 ${filled.length} 個案例沒有寫齊契約要求的輸入，由工具補上中性內容（${[...new Set(filled.flatMap((r) => r.filled))].join("、")}）；逐案例清單在 result.json 的 requests。`, ""] : []),
    "只用文字畫面，沒有附截圖，因此不能證明看圖能力。",
    "",
    "## 設定",
    "",
    table(["步驟", "提示版本", "提示雜湊（前 12 碼）", "effort", "輸出上限"], plan.steps.map((s) => [STEP_NAMES[s.promptId] ?? s.promptId, s.promptVersion, s.sha256.slice(0, 12), s.effort, number(s.maxTokens)])),
    "",
    `SDK ${result.sdkVersion}；門檻 ${result.thresholdsVersion}；案例雜湊 ${result.casesSha256.slice(0, 12)}。原始回覆與每一題的評分在 result.json。`,
  ].join("\n")}\n`;
}
