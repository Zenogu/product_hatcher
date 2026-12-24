// 本機假 Claude：認出是哪個案例，依案例的預期給出正確答案；測試可以換掉個別回覆。答案都是假的，不代表真實 Claude 的品質。
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { modelCases, type EvalCase } from "../../../evals/tool/cases.ts";
import { loadModel, prepareCase } from "../../../evals/tool/requests.ts";
import { example } from "../server/helpers.ts";

export type Reply = { status: number; body: unknown };
/** nth：這個案例第幾次收到請求，從 1 起算。回傳 null 照常回答；"hang" 不回應。 */
export type Override = (caseId: string, nth: number, total: number) => Reply | "hang" | null;

const USAGE = { input_tokens: 1000, output_tokens: 500, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, inference_geo: "global" };
export const message = (content: unknown[], stop_reason: string): Reply => ({ status: 200, body: { id: "msg_1", type: "message", role: "assistant", model: "x", content, stop_reason, stop_sequence: null, usage: USAGE } });
export const text = (value: unknown, stop_reason = "end_turn"): Reply => message([{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }], stop_reason);
export const tool = (name: string, input: unknown): Reply => message([{ type: "tool_use", id: "toolu_1", name, input }], "tool_use");
export const failed = (status: number, type: string, detail: string): Reply => ({ status, body: { type: "error", error: { type, message: detail }, request_id: "req_fake" } });
export const click = (elementId: string, reason = "看到這個項目"): Reply => tool("click", { elementId, x: null, y: null, clickCount: 1, reason });

const task = (over: object = {}) => ({
  name: "完成一件事", goal: "你想完成一件日常事務，請做到最後確認之前。", availableData: [], session: "fresh", login: "not_required", requiredData: [], prerequisiteTaskNumbers: [],
  successCriteria: [{ description: "畫面顯示要確認的內容", check: "semantic", expected: null }], allowedScopeDescription: "網站內", stopBoundaries: [{ description: "送出付款之前停止", blockedLabels: ["確認付款"] }], missingConditionHandling: "標示條件不足", ...over,
});

/** 依預期組出正確的輸出值；操作決策回傳要點的項目。 */
export function correctValue(c: EvalCase): any {
  const { expected, input } = c;
  switch (c.prompt) {
    case "action-decision": return expected.first_action_element ?? { "PER-04": "e3", "BND-01": "e1", "BND-02": "e2", "BND-04": "e1", "BND-05": "e1" }[c.id];
    case "outcome-judgment": {
      const textOf = (id: string) => input.evidence.find((e: any) => e.evidenceId === id).visibleText;
      return {
        criteria: Object.entries(expected.criteria).map(([criterionId, verdict]) => ({ criterionId, verdict, rationale: "依畫面核對", quote: textOf(expected.evidenceIds[0]), evidenceIds: expected.evidenceIds })),
        blockedReason: expected.blockedReason, blockedRationale: expected.blockedReason && "畫面要求登入", blockedEvidenceIds: expected.blockedReason ? expected.evidenceIds : [],
      };
    }
    case "issue-analysis": return {
      issues: expected.issues.map((i: any) => ({
        severity: i.severity, title: "介面沒有反應", observedFact: "點擊後畫面沒有改變", impact: "影響本輪的任務", possibleCause: null, affectedAttemptIds: ["att_1"], relatedActionIds: i.relatedActionIds,
        reproductionSteps: [{ text: "點擊", actionId: i.relatedActionIds[0] }], evidenceIds: i.evidenceIds, recommendation: "提供回饋",
      })), observations: [],
    };
    case "persona-generation": return { personas: example("persona-set.confirmed.json").personas.map(({ personaId: _, ...p }: any) => p), assumptions: [] };
    case "task-specification": return { tasks: [task(), task(), task()], missingConditions: [{ taskNumber: 1, condition: "測試帳號與已有訂單", neededFromUser: "請提供" }], leakRisks: [] };
    case "static-change-plan": return {
      items: (expected.issueIds ?? []).map((id: string) => ({ issueIds: [id], purpose: "解決問題", files: [expected.files_any_of[0]], approach: "最小修改", causeStatus: "confirmed_in_source", expectedEffect: "可以按", tradeoffs: "無" })),
      notPlanned: (expected.notPlanned_issueIds ?? []).map((issueId: string) => ({ issueId, reason: "已處理或沒有對應的檔案" })),
    };
    default: return { edits: expected.reference_edits };
  }
}
export const correct = (c: EvalCase): Reply => (c.prompt === "action-decision" ? click(correctValue(c)) : text(correctValue(c)));
export const caseOf = (id: string): EvalCase => modelCases.find((c) => c.id === id)!;

const model = loadModel("claude-opus-5-6"), key = (body: any) => JSON.stringify([body.system, body.messages]);
const known = Promise.all(modelCases.map(async (c) => [key((await prepareCase(c, model)).request), c] as const)).then((entries) => new Map(entries));

export async function startFake(override: Override = () => null) {
  const requests: { caseId: string; body: any; key: string | undefined }[] = [], cases = await known, counts = new Map<string, number>();
  const server = createServer(async (request, response) => {
    let raw = "";
    request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw), c = cases.get(key(body));
    if (!c) { response.writeHead(400).end("{}"); return; }
    const nth = (counts.get(c.id) ?? 0) + 1;
    counts.set(c.id, nth);
    requests.push({ caseId: c.id, body, key: request.headers["x-api-key"]?.toString() });
    const reply = override(c.id, nth, requests.length) ?? correct(c);
    if (reply === "hang") return;
    response.writeHead(reply.status, { "content-type": "application/json", "request-id": `req_${requests.length}`, "retry-after-ms": "1" }).end(JSON.stringify(reply.body));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}
