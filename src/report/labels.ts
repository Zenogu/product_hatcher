// 代碼 → 畫面文字。原因與策略文字直接取自契約目錄，這裡不另寫一份。
import reasonCatalog from "../../contracts/catalog/reason-codes.v1.json" with { type: "json" };
import strategyCatalog from "../../contracts/catalog/persona-strategy.v1.json" with { type: "json" };
import type { ActionEvent } from "../shared/generated/action-event.schema.d.ts";
import type { Persona, Run } from "../shared/generated/run.schema.d.ts";
import type { TaskAttempt } from "../shared/generated/task-attempt.schema.d.ts";
import type { Issue } from "../shared/generated/analysis.schema.d.ts";

const lookup = (list: { code: string; label: string }[]) => {
  const map = new Map(list.map((x) => [x.code, x.label]));
  return (code: string) => map.get(code) ?? "原因不明";
};
export const reasonLabel = lookup(reasonCatalog.reasons);
/** 任務為什麼停下；另可為條件不足與執行錯誤的原因。 */
export const stopLabel = lookup([...reasonCatalog.reasons, ...reasonCatalog.loopStopReasons]);
export const reviewLabel = lookup(reasonCatalog.reviewReasons);
export const previewLabel = lookup(reasonCatalog.previewLimits);

export type Result = NonNullable<TaskAttempt["outcome"]> | "interrupted" | "not_run";
export const RESULT: Record<Result, string> = {
  completed: "完成", not_completed: "未完成", blocked_precondition: "條件不足", execution_error: "執行錯誤", interrupted: "中斷", not_run: "未執行",
};
export const SEVERITY: Record<Issue["severity"], string> = { blocker: "阻斷", major: "重大阻礙", minor: "輕微困擾" };
export const VERDICT = { met: "達成", not_met: "沒有達成", uncertain: "無法確認" };
export const LEVEL = { low: "低", medium: "中", high: "高" };
export const CHANGED: Record<NonNullable<Run["comparison"]>["changedSettings"][number], string> = {
  test_target: "測試對象", project_url: "網址", project_summary: "簡介", access_conditions: "存取條件", personas: "人設", tasks: "任務",
  limits: "執行限制", model: "模型", prompts: "提示版本", browser: "測試瀏覽器",
};

export function strategyText(strategy: Persona["strategy"]): string {
  const label = (field: keyof Persona["strategy"]) =>
    strategyCatalog.fields.find((f) => f.field === field)?.options.find((o) => o.value === strategy[field])?.label ?? "";
  return `${label("scanScope")}，${label("entryPreference")}；${label("labelMatching")}。${label("switchAfter")}沒反應就換方法，${label("giveUpAfter")}走不通就放棄；送出前：${label("reviewBeforeSubmit")}。`;
}

const DIRECTION: Record<string, string> = { up: "上", down: "下", left: "左", right: "右" };
const DESTINATION: Record<string, string> = { back: "返回上一頁", reload: "重新整理頁面", start_page: "回到起始頁", previous_tab: "回到上一個分頁" };

export function actionText({ kind, target, params, click }: ActionEvent): string {
  const point = click?.point ?? (params.requestedPoint as { x: number; y: number } | null | undefined);
  const name = target?.label ? `「${target.label}」` : point ? `畫面位置（${Math.round(point.x)}, ${Math.round(point.y)}）` : "沒有文字的項目";
  switch (kind) {
    case "click": return `${params.clickCount === 2 ? "連點兩下" : "點擊"}${name}`;
    case "type_text": return params.sensitive
      ? `在${name}輸入測試帳號的${params.credentialField === "password" ? "密碼" : "帳號"}（內容不保存）`
      : `在${name}輸入「${String(params.text ?? "")}」`;
    case "press_key": return `按下 ${String(params.key)} 鍵`;
    case "scroll": return `往${DIRECTION[String(params.direction)]}捲動 ${String(params.amountPx)} px`;
    case "hover": return `把游標移到${name}`;
    case "select_option": return `在${name}選擇「${String(params.optionLabel)}」`;
    case "navigate": return DESTINATION[String(params.destination)]!;
    case "respond_dialog": return params.response === "accept" ? "在對話框按下確定" : "在對話框按下取消";
  }
}

export function actionResult(a: ActionEvent): string {
  const parts = [
    a.status === "failed" ? "操作失敗" : a.status === "rejected" ? "操作被攔下" : a.status === "unknown" ? "已送出，但無法確認結果" : null,
    a.error?.message.replace(/。$/, ""),
    a.stateChanged === null ? (a.status === "succeeded" ? "無法確認畫面是否改變" : null) : a.stateChanged ? "畫面有改變" : "畫面沒有改變",
    a.noProgressStreak >= 2 && `連續 ${a.noProgressStreak} 次沒有進展`,
  ];
  return parts.filter(Boolean).join("，");
}
