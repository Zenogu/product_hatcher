// 計畫、執行與保存。每次請求後都存檔，所以任何時候中斷都保留已有結果。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { createModel, ModelError, type ModelRequest } from "../../src/server/model/index.ts";
import { MAX_TURNS, singles, toolInputValid, turnRequest, turns, type Finding, type Single, type Turn } from "./checks.ts";
import { BudgetStop, createMeter, type Call } from "./meter.ts";
import type { Screens } from "./pages.ts";
import { bound, MODEL_IDS, PRICES, worstUsd, type Bound, type ModelId } from "./pricing.ts";
import { planText, summary } from "./report.ts";

export const OFFICIAL_URL = "https://api.anthropic.com";
/** 只有暫時性的失敗才重送一次；重送同樣要先通過費用檢查。 */
const RETRIES = 1, TIMEOUT_MS = 120_000;
const sdkVersion: string = JSON.parse(readFileSync(new URL("../../node_modules/@anthropic-ai/sdk/package.json", import.meta.url), "utf8")).version;

export type PlanItem = { check: string; label: string; calls: number; inputTokens: number; outputTokens: number; worstUsd: number; roughUsd: number };
export type Plan = { models: { model: ModelId; items: PlanItem[] }[]; calls: number; worstUsd: number; roughUsd: number };
export type TurnResult = { turn: number; expectedTool: string; tool: string | null; inputValid: boolean; followed: boolean; toolCalls: number };
export type ModelResult = { model: ModelId; findings: (Finding & { check: string })[]; notRun: { label: string; reason: string }[]; turns: TurnResult[] };
export type Report = {
  status: "running" | "completed" | "incomplete"; stopReason: string | null; startedAt: string; finishedAt: string | null; maxUsd: number; chargedUsd: number;
  sdkVersion: string; prompts: string[]; plan: Plan; models: ModelResult[]; calls: Call[];
};

/** 粗估用的每次輸出 token；只是猜測，實測後以報告為準。 */
const ROUGH_OUTPUT: Record<string, number> = { reading: 800, coordinates: 600, outputs: 5000, conversation: 300 };
/** 粗估：文字約 2.5 個位元組一個 token；多輪往返假設每輪都命中快取。只供參考，不用來守門。 */
function roughUsd(model: ModelId, check: string, bounds: Bound[]): number {
  const price = PRICES[model], output = ROUGH_OUTPUT[check]!;
  let cached = 0, total = 0;
  for (const [i, b] of bounds.entries()) {
    const input = b.textBytes / 2.5 + b.imageTokens + i * output;
    total += check === "conversation" ? cached * price.read + (input - cached) * price.write5m : input * price.input;
    total += output * price.output;
    cached = input;
  }
  return total / 1e6;
}

export function makePlan(checks: Single[], script: Turn[]): Plan {
  const models = MODEL_IDS.map((model) => {
    const item = (check: string, label: string, bounds: Bound[]): PlanItem => ({
      check, label, calls: bounds.length, inputTokens: bounds.reduce((n, b) => n + b.inputTokens, 0), outputTokens: bounds.reduce((n, b) => n + b.outputTokens, 0),
      worstUsd: bounds.reduce((n, b) => n + worstUsd(model, b), 0), roughUsd: roughUsd(model, check, bounds),
    });
    // 多輪往返：假設先前每一輪的輸出都用滿，而且都會再送一次。
    const messages: Anthropic.MessageParam[] = [];
    const rounds = script.map((turn, i) => {
      messages.push({ role: "user", content: turn.content(i ? "t".repeat(64) : null) });
      const request = turnRequest(messages), limit = bound(request, i * request.max_tokens);
      messages.push({ role: "assistant", content: "x" });
      return limit;
    });
    return { model, items: [...checks.map((c) => item(c.check, c.label, [bound(c.request)])), item("conversation", `工具往返 ${script.length} 輪`, rounds)] };
  });
  const all = models.flatMap((m) => m.items);
  return { models, calls: all.reduce((n, i) => n + i.calls, 0), worstUsd: all.reduce((n, i) => n + i.worstUsd, 0), roughUsd: all.reduce((n, i) => n + i.roughUsd, 0) };
}

/** 準備所有請求並計算費用；不連線，也不需要金鑰。 */
export function prepare(screens: Screens) {
  // 只借用產品載入提示的方式；這個連線不會送出任何請求。
  const { prompts } = createModel({ modelId: MODEL_IDS[0]!, baseURL: OFFICIAL_URL, secrets: { apiKey: async () => null } });
  const checks = singles(screens, prompts), script = turns(screens);
  if (script.length !== MAX_TURNS) throw new Error("往返輪數與文件不符");
  return { checks, script, prompts: [...prompts.values()].map((p) => p.promptVersion), plan: makePlan(checks, script) };
}

export function parseMaxUsd(value: string | undefined): number {
  const max = /^\d+(\.\d+)?$/.test(value?.trim() ?? "") ? Number(value) : NaN;
  if (!(max > 0)) throw new Error("沒有執行：必須設定 UXT_MAX_USD（美元，大於 0 的數字），作為這次的花費上限。");
  return max;
}

/** vitest 由 AI 代理執行時會藏起 console.log，所以直接寫到標準輸出，確保送出前就看得到費用。 */
export const printNow = (text: string): void => { process.stdout.write(`${text}\n`); };

export type RunOptions = {
  screens: Screens; env: Record<string, string | undefined>; outDir: string;
  /** 只有測試會指定本機假伺服器。 */
  baseURL?: string; signal?: AbortSignal; print?: (text: string) => void; retryWaitMs?: number;
};

export async function runLiveCheck({ screens, env, outDir, baseURL = OFFICIAL_URL, signal, print = printNow, retryWaitMs = 5_000 }: RunOptions): Promise<Report> {
  const { checks, script, prompts, plan } = prepare(screens);
  print(planText(plan));
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey || env.UXT_ALLOW_PAID !== "1") throw new Error("沒有執行：必須同時有 ANTHROPIC_API_KEY 與 UXT_ALLOW_PAID=1。");
  const maxUsd = parseMaxUsd(env.UXT_MAX_USD);
  print(`這次的花費上限（UXT_MAX_USD）：US$${maxUsd}。${maxUsd < plan.worstUsd ? "低於最高費用，可能中途停止；已完成的結果仍會保存。" : "足以涵蓋最高費用（不含重送）。"}`);

  const redact = (text: string) => text.replaceAll(apiKey, "[已遮蔽]").replace(/sk-ant-[\w-]+/g, "[已遮蔽]");
  const report: Report = {
    status: "running", stopReason: null, startedAt: new Date().toISOString(), finishedAt: null, maxUsd, chargedUsd: 0, sdkVersion, prompts, plan,
    models: MODEL_IDS.map((model) => ({ model, findings: [], notRun: [], turns: [] })), calls: [],
  };
  mkdirSync(outDir, { recursive: true });
  const put = (name: string, text: string) => { const file = join(outDir, name); writeFileSync(`${file}.tmp`, redact(text)); renameSync(`${file}.tmp`, file); };
  const save = () => { put("result.json", `${JSON.stringify(report, null, 2)}\n`); put("summary.md", summary(report)); };
  const meter = createMeter({ baseURL, maxUsd, redact, onCall: (call) => {
    report.calls.push(call);
    print(`${call.model}　${call.label}：${call.error ?? call.stopReason ?? "沒有收到回覆"}，${(call.ms / 1000).toFixed(1)} 秒`);
  } });
  const abort = () => meter.stop("使用者中止");
  if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  try {
    save();
    // 一邊出現程式錯誤時，先讓另一邊停止並結算，再存檔、回報。
    const results = await Promise.allSettled(report.models.map((result) => runModel(result).catch((error: unknown) => {
      meter.stop(`程式錯誤：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    })));
    for (const r of results) if (r.status === "rejected") throw r.reason;
  } finally {
    signal?.removeEventListener("abort", abort);
    meter.close();
    report.stopReason = meter.stopped();
    report.status = report.stopReason || report.models.some((m) => m.notRun.length) ? "incomplete" : "completed";
    report.finishedAt = new Date().toISOString();
    report.chargedUsd = meter.spent();
    save();
  }
  return report;

  async function runModel(result: ModelResult): Promise<void> {
    const model = createModel({ modelId: result.model, baseURL, secrets: { apiKey: async () => apiKey! } });
    const send = async (check: string, label: string, request: ModelRequest, history = 0): Promise<Anthropic.Message> => {
      for (let attempt = 1; ; attempt++) {
        // SDK 不自行重試，否則重試不會經過費用檢查。
        const { value, failure, call } = await meter.run({ model: result.model, check, label, attempt }, request, history, () => model.send(request, { maxRetries: 0, timeoutMs: TIMEOUT_MS, ...(signal && { signal }) }));
        report.chargedUsd = meter.spent();
        save();
        if (value) return value.message;
        const temporary = failure instanceof ModelError && (failure.reason === "model_unavailable" || failure.reason === "model_timeout") && (call.httpStatus === null || call.httpStatus === 429 || call.httpStatus >= 500);
        if (!temporary || attempt > RETRIES || meter.stopped()) throw failure;
        await new Promise((resolve) => setTimeout(resolve, Math.min(60_000, Math.max(retryWaitMs, (call.retryAfterSeconds ?? 0) * 1000))));
      }
    };
    /** 停止或單項失敗時記下原因，其他項目照常進行。 */
    const attempt = async (label: string, work: () => Promise<void>) => {
      try { await work(); } catch (error) {
        const known = error instanceof BudgetStop || error instanceof ModelError;
        if (!known) throw error;
        const last = report.calls.findLast((c) => c.model === result.model);
        result.notRun.push({ label, reason: meter.stopped() ?? `${(error as ModelError).reason}${last?.error ? `（${last.error}）` : last?.stopReason ? `（停止原因 ${last.stopReason}）` : ""}` });
      }
    };

    for (const { check, label, request, score } of checks) await attempt(label, async () => {
      const message = await send(check, label, request);
      const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      let findings: Finding[];
      try { findings = score(text); } catch (error) {
        // 已經付費取得的回覆，不能因為評分失敗而讓整次實測中斷。
        findings = [{ id: `${label}.json`, title: label, result: "fail", detail: `回覆無法評分：${String(error).slice(0, 200)}` }];
      }
      result.findings.push(...findings.map((f) => ({ check, ...f })));
    });

    await attempt(`工具往返 ${script.length} 輪`, async () => {
      const messages: Anthropic.MessageParam[] = [];
      let toolUseId: string | null = null, history = 0;
      for (const [index, turn] of script.entries()) {
        messages.push({ role: "user", content: turn.content(toolUseId) });
        const message = await send("conversation", `工具往返第 ${index + 1} 輪`, turnRequest(messages), history);
        if (message.content.length) messages.push({ role: "assistant", content: message.content as Anthropic.ContentBlockParam[] }); // 原樣放回，包含思考內容
        history += message.usage.output_tokens;
        const uses = message.content.filter((b) => b.type === "tool_use"), use = uses[0];
        toolUseId = use?.id ?? null;
        result.turns.push({ turn: index + 1, expectedTool: turn.tool, tool: use?.name ?? null, toolCalls: uses.length, inputValid: !!use && toolInputValid(use.name, use.input), followed: use?.name === turn.tool && turn.matches(use.input) });
        if (uses.length > 1) { // 已要求關閉平行呼叫；只回覆其中一個會被拒絕，所以停在這裡
          result.notRun.push({ label: `工具往返第 ${index + 2} 輪之後`, reason: "模型一次呼叫了多個工具" });
          break;
        }
      }
    });
  }
}

