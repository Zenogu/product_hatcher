// 給人看的文字：執行前的計畫，以及執行後的白話摘要。
import { inputTotal, PRICES, PRICE_SOURCE, REGION_FACTOR, usd } from "./pricing.ts";
import type { Call } from "./meter.ts";
import type { ModelResult, Plan, Report } from "./run.ts";

const number = (value: number) => Math.round(value).toLocaleString("en-US");
/** 表格內容不能含直線或換行。 */
const cell = (text: string) => text.replace(/\s*\n\s*/g, " ").replaceAll("|", "｜");
const table = (head: string[], rows: string[][]) => [head, head.map(() => "---"), ...rows].map((r) => `| ${r.map(cell).join(" | ")} |`).join("\n");

export function planText(plan: Plan): string {
  return [
    "## 要做的呼叫與最高費用",
    "",
    table(["型號", "項目", "呼叫數", "輸入上限 token", "輸出上限 token", "最高費用"], plan.models.flatMap(({ model, items }) => items.map((i) => [model, i.label, String(i.calls), number(i.inputTokens), number(i.outputTokens), usd(i.worstUsd)]))),
    "",
    `合計 ${plan.calls} 次呼叫，最高 ${usd(plan.worstUsd)}；粗估實際約 ${usd(plan.roughUsd)}（猜測值，不是保證）。`,
    "暫時性失敗（連線、逾時、429、5xx）最多重送一次，不含在上面的合計，但每次重送也要先通過花費上限檢查。",
    "",
    `算式：最高費用 ＝（輸入上限 × 快取寫入單價 ＋ max_tokens × 輸出單價）× ${REGION_FACTOR}（限定美國執行時的加價）。`,
    "輸入上限 ＝ 請求文字的 UTF-8 位元組數（一個 token 至少一個位元組）＋ 每張截圖 ⌈寬/28⌉×⌈高/28⌉ ＋ 先前每輪輸出用滿 ＋ 每則訊息 100 ＋ 官方附加說明 2,000。",
    `每百萬 token 單價（輸入／5 分鐘快取寫入／快取讀取／輸出）：${Object.entries(PRICES).map(([m, p]) => `${m} US$${p.input}／${p.write5m}／${p.read}／${p.output}`).join("；")}。`,
    `來源：${PRICE_SOURCE.url}（查閱日期 ${PRICE_SOURCE.checkedOn}）。`,
  ].join("\n");
}

const median = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0; };

function conversation(model: ModelResult, calls: Call[], planned: number): string[] {
  const { turns } = model, ok = calls.filter((c) => c.check === "conversation" && c.usage), last = ok.at(-1);
  if (!last) return ["工具往返：沒有取得結果。"];
  const total = ok.reduce((n, c) => n + inputTotal(c.usage!), 0), read = ok.reduce((n, c) => n + (c.usage!.cache_read_input_tokens ?? 0), 0);
  const output = ok.map((c) => c.usage!.output_tokens), ms = ok.map((c) => c.ms);
  const used = new Set(turns.filter((t) => t.inputValid).map((t) => t.tool)), wanted = new Set(turns.map((t) => t.expectedTool));
  return [
    `工具往返：完成 ${turns.length}／${planned} 輪。10 個 strict 工具與截圖一起送出，API 有接受；成功用過 ${used.size} 種工具（到目前為止要求過 ${wanted.size} 種）。`,
    "",
    table(["項目", "結果"], [
      ["工具輸入完全符合定義（strict）", `${turns.filter((t) => t.inputValid).length}／${turns.length}`],
      ["照指示選對工具與參數", `${turns.filter((t) => t.followed).length}／${turns.length}`],
      ["一次只呼叫一個工具", turns.every((t) => t.toolCalls <= 1) ? "是" : "否"],
      ["快取", read > 0 ? `有命中；輸入 token 有 ${((read / total) * 100).toFixed(1)}% 來自快取` : "沒有命中"],
      ["最後一輪請求大小", `${(last.requestBytes / 1e6).toFixed(2)} MB（官方上限 128 MB），含 ${last.bound.images} 張截圖`],
      ["最後一輪輸入 token", number(inputTotal(last.usage!))],
      ["每輪輸出 token（含思考）", `中位數 ${number(median(output))}，最多 ${number(Math.max(...output))}（本次上限 2,000；正式上限 8,000）`],
      ["每輪時間", `中位數 ${(median(ms) / 1000).toFixed(1)} 秒，最久 ${(Math.max(...ms) / 1000).toFixed(1)} 秒（逾時上限 120 秒）`],
      ["整段費用", usd(ok.reduce((n, c) => n + c.costUsd!, 0))],
    ]),
  ];
}

function modelSection(model: ModelResult, report: Report): string[] {
  const calls = report.calls.filter((c) => c.model === model.model), known = calls.filter((c) => c.costUsd !== null);
  const planned = report.plan.models.find((m) => m.model === model.model)!.items.find((i) => i.check === "conversation")!.calls;
  const RESULT = { pass: "通過", fail: "未通過", review: "要由人看" };
  return [
    `## ${model.model}`,
    "",
    `送出 ${calls.length} 次請求，依官方單價計算的費用 ${usd(known.reduce((n, c) => n + c.costUsd!, 0))}。`,
    "",
    ...conversation(model, calls, planned),
    "",
    ...(model.findings.length ? [table(["檢查", "結果", "說明"], model.findings.map((f) => [f.title, RESULT[f.result], f.detail])), ""] : []),
    ...(model.notRun.length ? ["沒有完成的項目：", "", ...model.notRun.map((n) => `- ${cell(n.label)}：${cell(n.reason)}`), ""] : []),
  ];
}

export function summary(report: Report): string {
  const unknown = report.calls.filter((c) => c.costUsd === null), known = report.calls.reduce((n, c) => n + (c.costUsd ?? 0), 0);
  const state = report.status === "completed" ? "全部項目都已執行" : report.status === "running" ? "執行中（或中途被強制關閉）" : "沒有全部完成，以下是已取得的結果";
  return `${[
    "# Claude 最小能力實測結果",
    "",
    `狀態：${state}${report.stopReason ? `。停止原因：${report.stopReason}` : ""}`,
    "",
    `- 開始：${report.startedAt}；結束：${report.finishedAt ?? "尚未結束"}`,
    `- 費用：${usd(known)}（依回覆的用量與官方單價計算，不是帳單）；花費上限 ${usd(report.maxUsd)}`,
    ...(unknown.length ? [`- 另有 ${unknown.length} 次請求沒有收到用量，無法確認是否計費，以最高 ${usd(unknown.reduce((n, c) => n + c.worstUsd, 0))} 計入上限`] : []),
    `- SDK ${report.sdkVersion}；API 版本 ${report.calls.find((c) => c.apiVersion)?.apiVersion ?? "未知"}`,
    `- 提示版本：${report.prompts.join("、")}`,
    "",
    "只代表這一次、這個示範站的結果，樣本很少，不能當成模型品質的結論。",
    "",
    ...report.models.flatMap((m) => modelSection(m, report)),
    planText(report.plan),
  ].join("\n")}\n`;
}
