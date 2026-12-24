// 問題分析與報告資料。分析失敗只影響分析狀態，測試結果、操作與截圖都不變。
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { validator } from "../../shared/contracts.ts";
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { Analysis as Draft } from "../../shared/generated/model-outputs.schema.d.ts";
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { Run } from "../../shared/generated/run.schema.d.ts";
import { ApiError } from "../errors.ts";
import { ModelError, type Model, type ModelRequest } from "../model/index.ts";
import type { Secrets } from "../secrets/index.ts";
import { files, type Storage } from "../storage/index.ts";
import { emptyAnalysis, loadFinishedRun, type RunRecord } from "./record.ts";
import { analysisRequest } from "./request.ts";
import { canSupportIssue, reviewDraft, type Review } from "./review.ts";

export { buildReport } from "./record.ts";

type Services = { storage: Storage; model: Model; secrets: Pick<Secrets, "apiKey" | "redactor"> };
type Job = { started: Promise<Analysis>; done: Promise<void>; controller: AbortController };
export type AnalysisService = ReturnType<typeof createAnalysisService>;

const isDraft = validator<Draft>("model-outputs.schema.json#/$defs/analysis");
const labels = new Map((JSON.parse(readFileSync(new URL("../../../contracts/catalog/reason-codes.v1.json", import.meta.url), "utf8")) as { reasons: { code: string; label: string }[] }).reasons.map((r) => [r.code, r.label]));

function failureMessage(error: unknown): string {
  if (error instanceof ModelError && error.reason === "cancelled") return "本工具在整理問題途中關閉，請再試一次。";
  if (error instanceof ApiError && error.code === "api_key_missing") return "尚未設定 Claude API 金鑰，設定後可重新分析。";
  const label = error instanceof ModelError ? labels.get(error.reason) : undefined;
  return `問題整理沒有完成：${label ?? "發生未預期的錯誤"}。測試結果仍保留，可重新分析。`;
}

const services = new WeakMap<Storage, AnalysisService>();
/** 路由與執行器必須用同一個服務，重複送出才會沿用進行中的那一次。 */
export function analysisFor(options: Services): AnalysisService {
  let service = services.get(options.storage);
  if (!service) services.set(options.storage, service = createAnalysisService(options));
  return service;
}

function createAnalysisService({ storage, model, secrets }: Services) {
  const jobs = new Map<string, Job>();
  let closed = false;
  /** event：已寫入檔案的進度事件，供 SSE 送出。failure：分析失敗的原因，供日誌使用。 */
  const events = new EventEmitter<{ event: [RunEvent]; failure: [runId: string, error: unknown] }>();

  /**
   * 保存分析狀態。run.json 是復原的依據：開始時最先寫、結束時最後寫，
   * 所以任何時候中斷，它都是 running，啟動復原會標為失敗。
   */
  async function save(run: Run, analysis: Analysis): Promise<void> {
    const { runId, schemaVersion } = run, { status, message } = analysis;
    const saveRun = () => storage.write(files.run(runId), { ...run, analysisStatus: status });
    if (status === "running") await saveRun();
    await storage.write(files.analysis(runId), analysis);
    const eventSeq = ((await storage.readLog(files.events(runId))).at(-1)?.eventSeq ?? 0) + 1;
    const event: RunEvent = { schemaVersion, eventSeq, runId, occurredAt: new Date().toISOString(), type: "analysis.status_changed", data: { status, message } };
    const append = storage.append(files.events(runId), event);
    // 連續排入佇列，讀取的人不會看到「事件已完成、狀態仍在進行」。
    await Promise.all([append, status !== "running" && saveRun()]);
    events.emit("event", event);
  }

  /** 格式錯誤：丟棄後重送，連續達上限就失敗。引用不符：附上說明再問一次，仍不符的由 reviewDraft 移除或降級。 */
  async function ask(record: RunRecord, request: ModelRequest, signal: AbortSignal): Promise<Review> {
    const { modelRequestTimeoutMs: timeoutMs, maxModelRetries: maxRetries, maxInvalidModelOutputs } = record.run.snapshot.limits;
    let messages = request.messages, corrected = false;
    for (let invalid = 0; ;) {
      let draft: unknown, content;
      try {
        ({ message: { content } } = await model.send({ ...request, messages }, { signal, timeoutMs, maxRetries }));
        draft = JSON.parse(content.flatMap((block) => (block.type === "text" ? block.text : [])).join(""));
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof ModelError && error.reason === "model_output_invalid")) throw error;
      }
      if (!content || !isDraft(draft)) {
        if (++invalid >= maxInvalidModelOutputs) throw new ModelError("model_output_invalid");
        continue;
      }
      const review = reviewDraft(draft, record);
      if (corrected || !review.problems.length) return review;
      corrected = true;
      invalid = 0;
      messages = [...messages, { role: "assistant", content }, {
        role: "user", content: `程式核對後，下列內容與紀錄不符：\n${JSON.stringify(review.problems.slice(0, 50))}\n請只引用紀錄中存在且互相對應的 ID，不要編造；沒有根據的項目請移除或改列為待驗證觀察。重新輸出完整結果。`,
      }];
    }
  }

  async function work(record: RunRecord, signal: AbortSignal): Promise<void> {
    const { run } = record;
    try {
      const prompt = model.prompts.get("issue-analysis");
      if (!prompt) throw new Error("找不到分析提示");
      const { issues, observations, dropped } = await ask(record, await analysisRequest(record, prompt, storage, await secrets.redactor()), signal);
      await save(run, {
        schemaVersion: run.schemaVersion, runId: run.runId, status: "completed", promptVersion: prompt.promptVersion, modelId: model.modelId, generatedAt: new Date().toISOString(), issues, observations,
        message: dropped ? `AI 另外提出 ${dropped} 項內容，因為與紀錄不符、任務沒有有效結果，或推論超出模擬測試的範圍，沒有列出。` : null,
      });
    } catch (error) {
      events.emit("failure", run.runId, error);
      await save(run, emptyAnalysis(run, "failed", failureMessage(error)));
    }
  }

  /** 回傳目前的分析；需要呼叫模型時才附上 record。 */
  async function begin(runId: string, automatic: boolean): Promise<{ analysis: Analysis; record?: RunRecord }> {
    const record = await loadFinishedRun(storage, runId), { run, attempts, analysis } = record;
    if (analysis.status === "completed" || (automatic && (run.status !== "completed" || analysis.status !== "not_started"))) return { analysis };
    if (!attempts.some(canSupportIssue)) {
      const nothing = emptyAnalysis(run, "failed", "這一輪沒有可分析的紀錄：沒有任何任務得到「完成」或「未完成」的結果。");
      await save(run, nothing);
      return { analysis: nothing };
    }
    if (!automatic && !await secrets.apiKey()) throw new ApiError("api_key_missing");
    const running = emptyAnalysis(run, "running");
    await save(run, running);
    return { analysis: running, record };
  }

  function start(runId: string, automatic: boolean): Promise<Analysis> {
    const current = jobs.get(runId);
    if (current) return current.started;
    if (closed) return Promise.reject(new ApiError("internal_error"));
    const controller = new AbortController(), begun = begin(runId, automatic);
    const done = begun.then(({ record }) => record && work(record, controller.signal))
      .catch((error: unknown) => { events.emit("failure", runId, error); }).finally(() => { jobs.delete(runId); });
    const started = begun.then(({ analysis }) => analysis);
    jobs.set(runId, { started, done, controller });
    return started;
  }
  const settled = async (): Promise<void> => { await Promise.all([...jobs.values()].map((job) => job.done)); };

  return {
    events,
    /** 使用者在報告頁手動執行。立即回傳 running；已完成時回傳現有結果，不再呼叫模型。 */
    analyze: (runId: string): Promise<Analysis> => start(runId, false),
    /**
     * 執行器在整輪結束、最後一個事件寫入後呼叫；之後這一輪的事件只由分析寫入，序號才會連續。
     * 只有正常跑完且還沒分析過才會執行，停止或失敗的測試不會呼叫模型。
     */
    analyzeAfterRun: (runId: string): Promise<Analysis> => start(runId, true),
    /** 等進行中的分析結束。 */
    settled,
    /** 取消進行中的分析並存成失敗；要在關閉儲存之前呼叫。 */
    close: async (): Promise<void> => {
      closed = true;
      for (const job of jobs.values()) job.controller.abort();
      await settled();
    },
  };
}
