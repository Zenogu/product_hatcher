// 登入準備：只看畫面上看得到的內容，由程式操作，不使用模型。操作另計次數，不算進任務。
import type { BlockedReason } from "../../shared/generated/common.schema.d.ts";
import type { ModelObservation } from "../../shared/generated/observation.schema.d.ts";
import type { ActionResult, TaskSession, ToolCall } from "../browser/index.ts";

const LOGIN = /登入|登錄|log ?in|sign ?in/i, LOGOUT = /登出|log ?out|sign ?out/i;
type Element = ModelObservation["elements"][number];
const short = ({ visibleLabel }: Element) => (visibleLabel && visibleLabel.trim().length <= 20 ? visibleLabel : "");
export const showsLogout = (o: ModelObservation): boolean => o.elements.some((e) => LOGOUT.test(short(e)));

export type SignInState = { username: boolean; password: boolean; submitted: boolean; waited: boolean; tried: string[] };
export type SignInStep = { do: "call"; call: ToolCall; then: Partial<SignInState> } | { do: "wait" } | { do: "done" } | { do: "fail"; reason: BlockedReason; message: string };
export const signInStart = (): SignInState => ({ username: false, password: false, submitted: false, waited: false, tried: [] });

const tool = (name: string, input: object): ToolCall => ({ name, input: { ...input, reason: null } });
const click = (e: Element) => tool("click", { elementId: e.elementId, x: null, y: null, clickCount: 1 });
const fill = (e: Element, credentialField: "username" | "password") => tool("type_text", { elementId: e.elementId, text: null, credentialField, clearFirst: true });

/** 目前畫面 → 下一步。 */
export function nextSignInStep(o: ModelObservation, state: SignInState): SignInStep {
  const at = o.elements.findIndex((e) => e.role === "password" && e.enabled), password = o.elements[at];
  if (password) {
    if (state.submitted) {
      return state.waited ? { do: "fail", reason: "credentials_rejected", message: "已填入測試帳號並送出，但網站仍停在登入畫面。" } : { do: "wait" };
    }
    const username = o.elements.slice(0, at).findLast((e) => e.role === "textbox" && e.enabled);
    if (username && !state.username) return { do: "call", call: fill(username, "username"), then: { username: true } };
    if (!state.password) return { do: "call", call: fill(password, "password"), then: { password: true } };
    const button = o.elements.slice(at).find((e) => e.role === "button" && e.enabled && LOGIN.test(short(e)));
    return { do: "call", call: button ? click(button) : tool("press_key", { key: "Enter" }), then: { submitted: true } };
  }
  if (state.submitted || showsLogout(o)) return { do: "done" };
  const entry = o.elements.find((e) => ["link", "button", "tab", "menuitem", "clickable"].includes(e.role) && e.enabled && LOGIN.test(short(e)) && !state.tried.includes(short(e)));
  if (entry) return { do: "call", call: click(entry), then: { tried: [...state.tried, short(entry)] } };
  return { do: "fail", reason: "start_state_not_reached", message: "在畫面上找不到可以登入的地方。" };
}

export type SignInResult = { ok: true } | { ok: false; reason: BlockedReason; message: string } | { ok: false; stopped: NonNullable<ActionResult["stopReason"]> };

/** checkpoint 在每一步之前呼叫；需要停下時由它丟出錯誤。 */
export async function signIn(session: TaskSession, { maxActions, checkpoint, signal }: { maxActions: number; checkpoint: () => void; signal: AbortSignal }): Promise<SignInResult> {
  const fail = (message: string): SignInResult => ({ ok: false, reason: "start_state_not_reached", message });
  let state = signInStart(), seen = session.started.observation, failures = 0;
  for (;;) {
    checkpoint();
    if (!seen) return fail("登入途中無法取得畫面。");
    const step = nextSignInStep(seen, state);
    if (step.do === "done") return { ok: true };
    if (step.do === "fail") return { ok: false, reason: step.reason, message: step.message };
    if (step.do === "wait") {
      const { toolResult, stopReason } = await session.waitAndObserve();
      if (stopReason) return { ok: false, stopped: stopReason };
      state = { ...state, waited: true };
      seen = toolResult.observation;
      continue;
    }
    if (session.actions("preparation").length >= maxActions) return fail("準備登入的操作次數已達上限。");
    const { action, toolResult, stopReason } = await session.act(step.call, { modelTurn: 0, phase: "preparation", signal });
    if (stopReason === "stop_boundary_reached") return fail("登入的操作碰到停止邊界，沒有送出。");
    if (stopReason) return { ok: false, stopped: stopReason };
    seen = toolResult.observation;
    // 沒有成功就依最新畫面再決定；連續失敗代表這個網站的登入方式無法自動完成。
    if (action.status === "succeeded") { state = { ...state, ...step.then }; failures = 0; }
    else if (++failures >= 3) return fail("登入的操作一直沒有成功。");
  }
}
