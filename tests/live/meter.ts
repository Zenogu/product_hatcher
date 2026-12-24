// 費用守門：送出前先保留最壞情況的金額，放不下就停止。沒有保留的請求一律擋在網路之前，包含 SDK 自己的重試。
import { AsyncLocalStorage } from "node:async_hooks";
import type Anthropic from "@anthropic-ai/sdk";
import type { ModelRequest } from "../../src/server/model/index.ts";
import { actualUsd, bound, inputTotal, usd, worstUsd, type Bound, type ModelId } from "./pricing.ts";

export class BudgetStop extends Error {
  constructor(message: string) { super(message); this.name = "BudgetStop"; }
}

/** 一次實際的網路請求。不含標頭，所以不會有金鑰。 */
export type Call = {
  model: ModelId; check: string; label: string; attempt: number; startedAt: string; ms: number;
  requestBytes: number; bound: Bound; worstUsd: number;
  /** 依用量計算的費用；沒有收到用量時為 null，此時以 worstUsd 計入累計。 */
  costUsd: number | null;
  usage: Anthropic.Usage | null; stopReason: string | null; httpStatus: number | null; requestId: string | null; apiVersion: string | null;
  error: string | null; retryAfterSeconds: number | null;
};
type Ticket = { model: ModelId; maxTokens: number; worst: number; used: boolean; call: Call };

export type Meter = ReturnType<typeof createMeter>;

export function createMeter({ baseURL, maxUsd, redact, onCall }: { baseURL: string; maxUsd: number; redact: (text: string) => string; onCall: (call: Call) => void }) {
  const tickets = new AsyncLocalStorage<Ticket>(), realFetch = globalThis.fetch, base = new URL(baseURL);
  let spent = 0, held = 0, stopped: string | null = null, wake: (() => void)[] = [];
  const stop = (reason: string): BudgetStop => { stopped ??= reason; return new BudgetStop(stopped); };

  /** 兩個型號同時進行時，先等另一邊結算，避免太早停止。 */
  async function reserve(worst: number): Promise<void> {
    for (;;) {
      if (stopped) throw new BudgetStop(stopped);
      if (spent + worst > maxUsd) throw stop(`下一次請求最多 ${usd(worst)}，加上已累計的 ${usd(spent)} 會超過上限 ${usd(maxUsd)}`);
      if (spent + held + worst <= maxUsd) { held += worst; return; }
      await new Promise<void>((resolve) => { wake.push(resolve); });
    }
  }

  async function guarded(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== base.origin) return realFetch(input, init);
    const ticket = tickets.getStore(), body = init?.body;
    if (!ticket || ticket.used || url.pathname !== "/v1/messages" || typeof body !== "string") throw new Error("這個請求沒有先保留費用，已擋下");
    const sent = JSON.parse(body) as { model?: string; max_tokens?: number };
    if (sent.model !== ticket.model || sent.max_tokens !== ticket.maxTokens) throw new Error("請求內容與保留的費用不符，已擋下");
    ticket.used = true;
    const { call } = ticket;
    call.requestBytes = Buffer.byteLength(body);
    call.apiVersion = new Headers(init?.headers).get("anthropic-version");
    const response = await realFetch(input, init);
    call.httpStatus = response.status;
    call.requestId = response.headers.get("request-id");
    const wait = Number(response.headers.get("retry-after") ?? NaN);
    call.retryAfterSeconds = Number.isFinite(wait) ? wait : null;
    const text = await response.text();
    try {
      const reply = JSON.parse(text) as Partial<Anthropic.Message> & { error?: { type?: string; message?: string } };
      if (response.ok && typeof reply.usage?.input_tokens === "number" && typeof reply.usage.output_tokens === "number") call.usage = reply.usage;
      call.stopReason = reply.stop_reason ?? null;
      if (!response.ok) call.error = redact(`${reply.error?.type ?? "error"}: ${reply.error?.message ?? ""}`).slice(0, 500);
    } catch { call.error = "回覆不是 JSON"; }
    return new Response(text, { status: response.status, headers: response.headers });
  }
  globalThis.fetch = guarded as typeof fetch;

  return {
    async run<T>(about: Pick<Call, "model" | "check" | "label" | "attempt">, request: ModelRequest, historyTokens: number, work: () => Promise<T>): Promise<{ value: T | null; failure: unknown; call: Call }> {
      const limit = bound(request, historyTokens), worst = worstUsd(about.model, limit);
      await reserve(worst);
      const call: Call = {
        ...about, startedAt: new Date().toISOString(), ms: 0, requestBytes: 0, bound: limit, worstUsd: worst, costUsd: null,
        usage: null, stopReason: null, httpStatus: null, requestId: null, apiVersion: null, error: null, retryAfterSeconds: null,
      };
      const ticket: Ticket = { model: about.model, maxTokens: request.max_tokens, worst, used: false, call }, started = performance.now();
      let value: T | null = null, failure: unknown = null;
      try { value = await tickets.run(ticket, work); } catch (error) { failure = error; }
      call.ms = Math.round(performance.now() - started);
      if (call.usage) call.costUsd = actualUsd(about.model, call.usage);
      // 沒有送出就不計費；送出後不知道用量（逾時、斷線、錯誤）則以最壞情況計。
      const charge = !ticket.used ? 0 : call.costUsd ?? worst;
      held -= worst;
      spent += charge;
      for (const resume of wake.splice(0)) resume();
      if (ticket.used) onCall(call);
      if (charge > worst || (call.usage && inputTotal(call.usage) > limit.inputTokens)) stop("實際用量超過事前估計的上限，表示估算方式有誤，為安全起見停止");
      return { value, failure, call };
    },
    /** 已計入上限的金額：有用量的照用量，沒有用量的照最壞情況。 */
    spent: () => spent,
    stopped: () => stopped,
    stop: (reason: string) => { stop(reason); for (const resume of wake.splice(0)) resume(); },
    close: () => { globalThis.fetch = realFetch; },
  };
}
