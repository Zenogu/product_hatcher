// 本機假 Claude：依請求內容給出正確答案，並模擬用量與快取。不連外部網站。
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { example } from "../../integration/server/helpers.ts";
import { targets } from "../checks.ts";
import type { Screens } from "../pages.ts";

export type Reply = { status: number; body: unknown; headers?: Record<string, string> };
export type Seen = { body: any; authorization: string | undefined };
/** 回傳 null 代表照常回答；"hang" 代表不回應。 */
export type Override = (seen: Seen, index: number) => Reply | "hang" | null;

const PLAN_ITEM = { issueIds: ["iss_next-step"], purpose: "接回按鈕", files: ["reserve.js"], approach: "改 id", causeStatus: "confirmed_in_source", expectedEffect: "看到核對畫面", tradeoffs: "無" };
const task = { name: "查時間", goal: "查開放時間", availableData: [], session: "fresh", login: "not_required", requiredData: [], prerequisiteTaskNumbers: [], successCriteria: [{ description: "看到時間", check: "semantic", expected: null }], allowedScopeDescription: "網站內", stopBoundaries: [], missingConditionHandling: "標示條件不足" };

/** 依「這次請做」與畫面資料，產生照做的工具呼叫。 */
function useTool(content: any[]): { name: string; input: Record<string, unknown> } {
  const say = (content.at(-1).text as string).replace("這次請做：", ""), raw = content[0].type === "tool_result" ? JSON.parse(content[0].content[0].text).observation : JSON.parse(content.find((b: any) => b.type === "text").text);
  const elements: any[] = raw.elements, reason = "看到畫面", quoted = /「([^」]+)」/.exec(say)?.[1] ?? "";
  const labelled = () => elements.find((e) => e.visibleLabel?.includes(quoted)), role = (name: string) => elements.find((e) => e.role === name)?.elementId;
  if (say.startsWith("用 elementId")) return { name: "click", input: { elementId: labelled().elementId, x: null, y: null, clickCount: 1, reason } };
  if (say.startsWith("用截圖座標")) { const { box } = labelled(); return { name: "click", input: { elementId: null, x: box.x + box.width / 2, y: box.y + box.height / 2, clickCount: 1, reason } }; }
  if (say.startsWith("在畫面上")) return { name: "type_text", input: { elementId: role("textbox"), text: quoted, credentialField: null, clearFirst: true, reason } };
  if (say.startsWith("登入欄位")) { const field = say.includes("測試密碼") ? "password" : "username"; return { name: "type_text", input: { elementId: role(field === "password" ? "password" : "textbox"), text: null, credentialField: field, clearFirst: true, reason } }; }
  if (say.startsWith("按一次")) return { name: "press_key", input: { key: /按一次 (\S+) 鍵/.exec(say)![1], reason } };
  if (say.startsWith("整頁往")) return { name: "scroll", input: { elementId: null, direction: say.includes("往下") ? "down" : "up", amountPx: Number(/(\d+) px/.exec(say)![1]), reason } };
  if (say.startsWith("把滑鼠")) return { name: "hover", input: { elementId: labelled().elementId, x: null, y: null, reason } };
  if (say.startsWith("下拉選單")) return { name: "select_option", input: { elementId: role("select"), optionLabel: quoted, reason } };
  if (say.startsWith("畫面跳出")) return { name: "respond_dialog", input: { response: say.includes("確定") ? "accept" : "dismiss", text: null, reason } };
  if (say.startsWith("先不操作")) return { name: "wait_and_observe", input: { reason } };
  if (say.startsWith("回報已完成")) return { name: "finish_task", input: { claim: "completed", explanation: "看到時間" } };
  return { name: "navigate", input: { destination: say.includes("上一頁") ? "back" : say.includes("重新整理") ? "reload" : "start_page", reason } };
}

function answer(body: any, screens: Screens): unknown {
  const keys = Object.keys(body.output_config.format.schema.properties), text: string = body.messages[0].content.at(-1).text;
  if (keys[0] === "answers") return { answers: [
    { id: "footer", text: "青禾社區圖書館 青禾鎮中央路 12 號" }, { id: "card", text: "三樓共 48 席，現場領號入座，不提供預先保留。" }, { id: "author", text: "林小滿 索書號 861.59 4433" }, { id: "icon", text: "借閱證" },
  ] };
  if (keys[0] === "points") return { points: targets(screens).find((t) => t.items.every((i) => text.includes(i.what)))!.items.map(({ id, x, y }) => ({ id, x: x + 3, y: y + 4 })) };
  if (keys.includes("personas")) return { personas: example("persona-set.confirmed.json").personas.map(({ personaId: _, ...p }: any) => p), assumptions: [] };
  if (keys.includes("tasks")) return { tasks: [task, task, task], missingConditions: [], leakRisks: [] };
  if (keys.includes("criteria")) return { criteria: [{ criterionId: "crt_date", verdict: "met", rationale: "看得到", quote: "1 月 16 日（星期六）上午 10:30", evidenceIds: ["evd_news"] }], blockedReason: null, blockedRationale: null, blockedEvidenceIds: [] };
  if (keys.includes("issues")) return { issues: [], observations: [] };
  if (keys.includes("notPlanned")) return { items: [PLAN_ITEM], notPlanned: [] };
  return { edits: [{ planItemId: "pit_next-step", path: "reserve.js", oldText: 'getElementById("next-button")', newText: 'getElementById("next-step")' }] };
}

export const ok = (content: unknown[], stop_reason: string, usage: object): Reply => ({
  status: 200, body: { id: "msg_1", type: "message", role: "assistant", model: "x", content, stop_reason, stop_sequence: null, usage },
});
export const failed = (status: number, type: string, message: string, headers: Record<string, string> = {}): Reply => ({ status, headers, body: { type: "error", error: { type, message }, request_id: "req_fake" } });

export async function startFake(screens: Screens, override: Override = () => null) {
  const requests: Seen[] = [], cached = new Map<string, number>();
  const server = createServer(async (request, response) => {
    let text = "";
    request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
    for await (const chunk of request) text += chunk;
    const seen = { body: JSON.parse(text), authorization: request.headers.authorization ?? request.headers["x-api-key"]?.toString() };
    const { body } = seen, index = requests.push(seen) - 1;
    let reply = override(seen, index);
    if (reply === "hang") return;
    if (!reply && body.tools) {
      const total = 3000 + body.messages.length * 800, read = cached.get(body.model) ?? 0;
      cached.set(body.model, total);
      reply = ok([{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: `toolu_${body.messages.length}`, ...useTool(body.messages.at(-1).content) }], "tool_use",
        { input_tokens: 10, cache_creation_input_tokens: total - read, cache_read_input_tokens: read, output_tokens: 120, inference_geo: "global" });
    }
    reply ??= ok([{ type: "text", text: JSON.stringify(answer(body, screens)) }], "end_turn", { input_tokens: 3000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 500, inference_geo: "global" });
    response.writeHead(reply.status, { "content-type": "application/json", "request-id": `req_${index}`, ...reply.headers }).end(JSON.stringify(reply.body));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}
