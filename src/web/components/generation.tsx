// 產生人設與產生任務共用：失敗原因的說法，以及下一步。
import { useEffect } from "react";
import { type ApiFailure, isUncertain } from "../api/client.ts";
import type { JobKind } from "../api/jobs.ts";
import type { ProjectState } from "../api/use-project.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";

const SITE_CODES: readonly string[] = ["site_unreachable", "login_required", "access_denied", "human_verification_required"];
type Next = "retry" | "settings" | "reload" | "none";
export type GenerationProblem = { tone: "warn" | "bad"; title: string; message: string; next: Next };

export function generationProblem(error: ApiFailure, what: "人設" | "任務"): GenerationProblem {
  if (isUncertain(error)) return { tone: "warn", title: `沒有收到結果，不確定是否已產生${what}`, message: `${error.message}恢復後請先重新讀取，確認有沒有新的${what}。`, next: "reload" };
  switch (error.code) {
    case "model_output_invalid": return { tone: "bad", title: "這次沒有產生成功", message: `Claude 的回覆無法使用，沒有留下不完整的${what}。再試一次可能會再產生費用。`, next: "retry" };
    case "model_quota_exceeded": return { tone: "bad", title: `Claude 額度不足，沒有產生${what}`, message: "請到 Claude 主控台確認額度，處理後再試一次。", next: "retry" };
    case "model_unavailable": return { tone: "warn", title: `目前連不上 Claude，沒有產生${what}`, message: "請檢查網路後再試一次。", next: "retry" };
    case "api_key_missing": return { tone: "warn", title: `還沒連接 Claude 帳號，沒有產生${what}`, message: "請先設定金鑰，再回來產生。", next: "settings" };
    case "api_key_rejected": return { tone: "bad", title: `Claude 金鑰無法使用，沒有產生${what}`, message: "金鑰無效或沒有權限。請更換金鑰，再回來產生。", next: "settings" };
    case "version_conflict": return { tone: "warn", title: `產生期間內容改過了，這次沒有儲存`, message: `為了避免蓋掉較新的內容，剛產生的${what}沒有保留。請檢視最新內容，再決定是否重新產生。`, next: "reload" };
    default: return { tone: "bad", title: `沒有產生${what}`, message: error.message, next: error.retryable ? "retry" : "none" };
  }
}

/** 目前的失敗原因。起始頁打不開或需要登入時，改到網址檢查結果，由那裡說明。 */
export function useGenerationFailure(kind: Exclude<JobKind, "access">, { jobs, projectId }: ProjectState): ApiFailure | null {
  const job = jobs[kind], error = job?.state === "failed" ? job.error : null, site = Boolean(error && SITE_CODES.includes(error.code));
  useEffect(() => { if (site) navigate(pathTo({ page: "site", projectId }), { replace: true }); }, [site]);
  return site ? null : error;
}
/** 給網址檢查頁：是不是剛才產生到一半被帶過來的。 */
export function interruptedBy({ jobs }: ProjectState): "personas" | "tasks" | null {
  const stopped = (kind: "personas" | "tasks") => { const job = jobs[kind]; return job?.state === "failed" && SITE_CODES.includes(job.error.code); };
  return stopped("personas") ? "personas" : stopped("tasks") ? "tasks" : null;
}
