// 操作的純規則：工具輸入 → 契約的動作參數、停止邊界比對、交給模型的固定說明。不碰瀏覽器。
import { validator } from "../../shared/contracts.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { ActionErrorCode } from "../../shared/generated/common.schema.d.ts";

/** 模型的一次工具呼叫；input 還沒檢查過。 */
export type ToolCall = { name: string; input: unknown };
export type PlannedAction = { kind: ActionEvent["kind"]; params: Record<string, unknown>; elementId: string | null; reason: string | null };

const SCHEMA: Record<ActionEvent["kind"], string> = { click: "clickParams", type_text: "typeTextParams", press_key: "pressKeyParams", scroll: "scrollParams", hover: "hoverParams", select_option: "selectOptionParams", navigate: "navigateParams", respond_dialog: "respondDialogParams" };
const isElementId = validator<string>("common.schema.json#/$defs/elementId");

/**
 * 檢查格式並轉成動作。回傳 null 代表模型的輸出格式錯誤：不算一次操作，由任務迴圈計入「格式錯誤」。
 * 帳號密碼欄位在這裡只留欄位代號，內容由執行器填入。
 */
export function planAction({ name, input }: ToolCall, credentialRef: string | null = null): PlannedAction | null {
  if (!Object.hasOwn(SCHEMA, name) || typeof input !== "object" || !input) return null;
  const kind = name as ActionEvent["kind"], i = input as Record<string, unknown>, elementId = i.elementId ?? null;
  if (elementId !== null && !isElementId(elementId)) return null;
  const pointed = () => (elementId !== null ? { targeting: "element", requestedPoint: null } : { targeting: "point", requestedPoint: { x: i.x, y: i.y } });
  let params: Record<string, unknown>;
  if (kind === "click") params = { ...pointed(), clickCount: i.clickCount };
  else if (kind === "hover") params = pointed();
  else if (kind === "type_text") {
    const sensitive = i.credentialField != null;
    params = { sensitive, text: sensitive ? null : i.text, credentialRef: sensitive ? credentialRef : null, credentialField: i.credentialField ?? null, clearFirst: i.clearFirst };
  } else if (kind === "press_key") params = { key: i.key };
  else if (kind === "scroll") params = { direction: i.direction, amountPx: i.amountPx };
  else if (kind === "select_option") params = { optionLabel: i.optionLabel };
  else if (kind === "navigate") params = { destination: i.destination };
  else params = { response: i.response, text: i.text ?? null };
  if ((kind === "type_text" || kind === "select_option") && elementId === null) return null;
  if (!validator(`action-event.schema.json#/$defs/${SCHEMA[kind]}`)(params)) return null;
  const reason = typeof i.reason === "string" && i.reason.trim() ? i.reason.slice(0, 4000) : null;
  return { kind, params, elementId: elementId as string | null, reason };
}

const plain = (text: string) => text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
/** 目標的任何一段可見文字等於停止邊界的標籤，就不可送出。 */
export function atBoundary(texts: readonly (string | null)[], boundaries: readonly { blockedLabels: readonly string[] }[]): boolean {
  const blocked = new Set(boundaries.flatMap((b) => b.blockedLabels).map(plain));
  return texts.some((t) => !!t && blocked.has(plain(t)));
}

/** 交給模型與寫進紀錄的說明；只用固定文字，不帶選擇器、網址、原始錯誤或次數。 */
export const MESSAGES: Record<ActionErrorCode, string> = {
  target_not_found: "畫面上沒有這個目標，請依最新畫面重新選擇。",
  target_not_visible: "目標已不在畫面上，或畫面在操作前改變了；沒有送出這個操作，請看最新畫面。",
  target_obscured: "目標被其他內容蓋住，沒有送出這個操作。",
  target_disabled: "目標目前停用，沒有送出這個操作。",
  target_not_editable: "無法操作該目標。",
  option_not_found: "目前沒有顯示這個選項；下拉選單要先點開。",
  no_dialog: "目前沒有開啟的對話框。",
  action_timeout: "操作已送出，但等太久沒有回應，無法確認結果。",
  navigation_failed: "頁面沒有成功開啟。",
  origin_not_allowed: "這個連結通往操作範圍以外的網站，沒有開啟。",
  stop_boundary: "已到達停止邊界，沒有送出這個操作。",
  sensitive_input_not_allowed: "這個欄位不能這樣填寫；帳號密碼只能使用提供的帳號欄位。",
  browser_error: "瀏覽器沒有完成這個操作。",
  interrupted: "測試已停止。",
};
export const DIALOG_FIRST = "請先回應瀏覽器對話框。", NO_PREVIOUS_PAGE = "沒有上一頁。", NO_PREVIOUS_TAB = "沒有其他分頁。", NO_UPLOAD = "這個工具不支援上傳檔案。", NO_PICTURE = "操作已送出，但無法取得操作後的畫面。";
