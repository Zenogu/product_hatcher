// 執行畫面的文字。原因直接取自契約目錄，這裡不另寫一份。
import catalog from "../../../contracts/catalog/reason-codes.v1.json" with { type: "json" };
import type { ActionEvent, RunProgress } from "../../shared/generated/run-event.schema.d.ts";

export const reasonLabel = (code: string): string => catalog.reasons.find((reason) => reason.code === code)?.label ?? "原因不明";

export const STAGE: Record<RunProgress["stage"], string> = {
  waiting: "準備中", checking_start_conditions: "檢查起始條件", executing_task: "正在操作", judging_result: "正在判定結果", stopping: "停止中", ended: "已結束",
};

const DIRECTION: Record<string, string> = { up: "向上", down: "向下", left: "向左", right: "向右" };
const DESTINATION: Record<string, string> = { back: "返回上一頁", reload: "重新整理頁面", start_page: "回到起始頁", previous_tab: "回到上一個分頁" };

export function actionText({ kind, target, params }: ActionEvent): string {
  const name = target?.label ? `「${target.label}」` : "沒有文字的位置";
  switch (kind) {
    case "click": return `${params.clickCount === 2 ? "連點兩下" : "點擊"}${name}`;
    case "type_text": return params.sensitive ? "已填入測試帳號資料" : `在${name}輸入「${String(params.text ?? "")}」`;
    case "press_key": return `按下 ${String(params.key)} 鍵`;
    case "scroll": return `${DIRECTION[String(params.direction)] ?? ""}捲動`;
    case "hover": return `停留在${name}`;
    case "select_option": return `在${name}選擇「${String(params.optionLabel)}」`;
    case "navigate": return DESTINATION[String(params.destination)] ?? "換頁";
    case "respond_dialog": return params.response === "accept" ? "在對話框按下確定" : "在對話框按下取消";
  }
}

const NOT_DONE: Partial<Record<ActionEvent["status"], string>> = { failed: "操作失敗", rejected: "操作被攔下", unknown: "已送出，但無法確認結果" };
export function actionResult({ status, stateChanged, error }: ActionEvent): string {
  const problem = NOT_DONE[status];
  if (problem) return error ? `${problem}：${error.message}` : problem;
  return stateChanged === null ? "無法確認畫面是否改變" : stateChanged ? "畫面有改變" : "畫面沒有改變";
}

/** 只代表系統執行時間，不是真人完成任務的時間。 */
export function elapsedText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000)), hours = Math.floor(total / 3600), two = (n: number) => String(n).padStart(2, "0");
  return `${hours ? `${hours} 小時 ` : ""}${hours ? two(Math.floor(total / 60) % 60) : Math.floor(total / 60)} 分 ${two(total % 60)} 秒`;
}
