// 修改介面的文案與純計算，不含畫面。
import reasonCatalog from "../../../contracts/catalog/reason-codes.v1.json" with { type: "json" };
import type { Issue } from "../../shared/generated/analysis.schema.d.ts";
import type { ChangePlan, PageComparison, Revision, StaticSource } from "../../shared/generated/change.schema.d.ts";
import { type ApiFailure, isUncertain } from "../api/client.ts";
import type { Relation } from "./plan-jobs.ts";

export const RELATION: Record<Relation, string> = { same_version: "同一版", different_version: "不同版", unknown: "不確定" };
export const UNSUPPORTED: Record<StaticSource["support"]["reasons"][number], string> = {
  framework_source: "找到需要先轉換才能執行的框架檔案。", bundled_output: "只有打包後的檔案，沒有可以直接編輯的原始內容。", no_entry_html: "找不到可以當入口的 HTML 檔。",
  too_large: "檔案太多或太大，超過 2,000 個檔案或共 100 MB。", link_outside_root: "裡面有連到資料夾外的捷徑，為了安全不讀取。", unreadable: "有檔案無法讀取，請檢查權限。",
};
export const PLAN_STATUS: Record<ChangePlan["status"], string> = { draft: "草稿", confirmed: "已確認", stale: "已失效" };
export const REVISION_STATUS: Record<Revision["status"], string> = { applying: "正在修改", checking: "正在檢查", capturing: "正在拍畫面", ready: "副本已就緒", failed: "沒有完成" };
export const CHECK: Record<Revision["checks"][number]["name"], string> = { syntax: "檔案格式", resources: "檔案引用", launch: "可以開啟", original_unchanged: "原始檔未改變", within_scope: "只改確認的範圍" };
type Reason = Extract<PageComparison["before"], { status: "failed" }>["reason"];
export const NOT_CAPTURED: Record<Reason, string> = { load_failed: "頁面打不開。", capture_timeout: "等太久，頁面沒有載入完成。", left_preview: "頁面自動離開預覽，連到別的地方。", browser_error: "測試瀏覽器發生錯誤。" };
export const limitLabel = (code: string) => reasonCatalog.previewLimits.find((x) => x.code === code)?.label ?? "原因不明";

type Failure = NonNullable<Revision["error"]>["code"];
/** again：計畫已經不能再用，要重新產生；retry：可以回同一份計畫再做一次。 */
export const FAILURE: Record<Failure, { title: string; next: "again" | "retry" }> = {
  original_changed: { title: "所依據的檔案在修改途中改變了", next: "again" }, outside_confirmed_scope: { title: "修改超出你確認的範圍，已停止", next: "again" },
  check_failed: { title: "修改後的檔案沒有通過檢查", next: "again" }, model_unavailable: { title: "Claude 沒有完成這次修改", next: "retry" },
  storage_failed: { title: "無法保存修改結果", next: "retry" }, app_interrupted: { title: "本工具在修改途中關閉", next: "retry" },
};

/** 依前後雜湊說明原始檔的狀況；沒有核對過就不說「沒有改變」。 */
export function originalText({ originalManifestSha256Before: before, originalManifestSha256After: after }: Pick<Revision, "originalManifestSha256Before" | "originalManifestSha256After">): string {
  if (before === null) return "原始資料夾已不在原位，這次沒有讀寫它。";
  if (after === null) return "本工具只改副本，不會寫入你的原始檔。";
  return before === after ? "你的原始檔沒有改變。" : "原始檔在修改期間被其他程式改過；本工具沒有寫入它。";
}

const RANK: Record<Issue["severity"], number> = { blocker: 0, major: 1, minor: 2 };
export type Numbered = ReadonlyMap<string, { number: number; title: string }>;
/** 問題編號要和報告一致：依等級排序，同級維持原順序。 */
export const issueNumbers = (issues: readonly Issue[]): Numbered =>
  new Map([...issues].sort((a, b) => RANK[a.severity] - RANK[b.severity]).map((issue, i) => [issue.issueId, { number: i + 1, title: issue.title }]));

export type DiffLine = { kind: "place" | "same" | "removed" | "added" | "note"; text: string };
/** 開頭兩行是檔名；之後每一行都照行首符號解讀，內容本身是「--」開頭也不會誤判。 */
export function diffLines(unified: string): DiffLine[] {
  const lines = unified.replace(/\n$/, "").split("\n"), first = lines.findIndex((line) => line.startsWith("@@"));
  return lines.slice(Math.max(first, 0)).map((line): DiffLine => {
    const text = line.slice(1).replace(/\r$/, ""), place = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line);
    if (place) return { kind: "place", text: `第 ${place[1]} 行` };
    if (line.startsWith("\\")) return { kind: "note", text: "檔案最後沒有換行" };
    return { kind: line.startsWith("-") ? "removed" : line.startsWith("+") ? "added" : "same", text };
  });
}

export type PlanProblem = { tone: "warn" | "bad"; title: string; message: string; settings?: boolean };
/** 產生計畫失敗。這一步從不修改檔案。 */
export function planProblem(error: ApiFailure): PlanProblem {
  if (isUncertain(error)) return { tone: "warn", title: "沒有收到結果，不確定是否已產生計畫", message: `${error.message}恢復後請先重新讀取這一頁；計畫若已產生，會列在「先前的計畫與修改版」。` };
  switch (error.code) {
    case "model_output_invalid": return { tone: "bad", title: "這次沒有產生計畫", message: "Claude 的回覆無法使用，沒有留下不完整的計畫。再試一次可能會再產生費用。" };
    case "model_quota_exceeded": return { tone: "bad", title: "Claude 額度不足，沒有產生計畫", message: "請到 Claude 主控台確認額度，處理後再試一次。" };
    case "model_unavailable": return { tone: "warn", title: "目前連不上 Claude，沒有產生計畫", message: "請檢查網路後再試一次。" };
    case "api_key_missing": return { tone: "warn", title: "還沒連接 Claude 帳號，沒有產生計畫", message: "請先設定金鑰，再回來產生。", settings: true };
    case "api_key_rejected": return { tone: "bad", title: "Claude 金鑰無法使用，沒有產生計畫", message: "金鑰無效或沒有權限。請更換金鑰，再回來產生。", settings: true };
    case "source_changed": return { tone: "warn", title: "檔案在讀取後改過了，沒有產生計畫", message: "所依據的檔案和登錄時不同，或已經不在原位。請確認檔案不再變動，重新提供原始碼。" };
    case "revision_not_ready": return { tone: "bad", title: "這個修改版不能當基礎", message: "它沒有完成，或檔案已經被改過。請選別的版本，或從原始檔重新開始。" };
    case "validation_failed": return { tone: "bad", title: "有內容需要修正，沒有產生計畫", message: error.details.map((d) => d.message).join(" ") || error.message };
    default: return { tone: "bad", title: "沒有產生計畫", message: error.message };
  }
}
