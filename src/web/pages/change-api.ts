// 報告、匯出與靜態修改用到的端點。
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { ChangeHistory, ConfirmRequest, CreatePlanRequest, CreateRunRequest, PlanView, PreviewView, RegisterSourceRequest, RevisionTestCheck, RunView } from "../../shared/generated/api.schema.d.ts";
import type { Revision, StaticSource } from "../../shared/generated/change.schema.d.ts";
import type { ApiError } from "../../shared/generated/error.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { API, ApiFailure, request } from "../api/client.ts";

// ---- 報告 ----
export const getReport = (runId: string, signal?: AbortSignal) => request<RunExport>("GET", `/runs/${runId}/report`, { signal });
export const analyzeRun = (runId: string) => request<Analysis>("POST", `/runs/${runId}/analysis`);
export const evidenceUrl = (runId: string, evidenceId: string) => `${API}/runs/${runId}/evidence/${evidenceId}`;

/** 先完整收到檔案才交給瀏覽器下載；失敗時才能顯示後端寫的原因，而不是下載到一份錯誤訊息。 */
export async function download(path: string, fallbackName: string): Promise<void> {
  let response: Response, data: Blob;
  try { response = await fetch(API + path, { cache: "no-store" }); data = await response.blob(); } catch { throw new ApiFailure("offline", "無法連線到本機服務，沒有下載檔案。請確認啟動本工具的視窗仍開著，再試一次。", true); }
  if (!response.ok) {
    let error: ApiError["error"] | undefined;
    try { error = (JSON.parse(await data.text()) as ApiError).error; } catch { /* 不是 JSON，下面當成無法使用 */ }
    if (!error?.code) throw new ApiFailure("unreadable", "本機服務的回應無法使用，沒有下載檔案。請重新啟動本工具，再試一次。", true);
    throw new ApiFailure(error.code, error.message, error.retryable, { details: error.details });
  }
  const link = document.createElement("a"), url = URL.createObjectURL(data);
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
export const downloadReport = (runId: string, kind: "zip" | "json") => download(`/runs/${runId}/export.${kind}`, `${runId}.${kind}`);

// ---- 靜態修改 ----
export const registerSource = (runId: string, body: RegisterSourceRequest) => request<StaticSource>("POST", `/runs/${runId}/sources`, { body });
export const getSource = (sourceId: string, signal?: AbortSignal) => request<StaticSource>("GET", `/sources/${sourceId}`, { signal });
export const listChanges = (projectId: string, signal?: AbortSignal) => request<ChangeHistory>("GET", `/projects/${projectId}/changes`, { signal });
export const createPlan = (runId: string, body: CreatePlanRequest) => request<PlanView>("POST", `/runs/${runId}/change-plans`, { body });
export const getPlan = (planId: string, signal?: AbortSignal) => request<PlanView>("GET", `/change-plans/${planId}`, { signal });
/** 草稿存檔後版本號不變，所以先比對內容是否仍是使用者看到的那一份（seen），才不會蓋掉別處的勾選。 */
export async function savePlan(planId: string, seen: string, baseVersion: number, includedPlanItemIds: string[]): Promise<PlanView> {
  if ((await getPlan(planId)).contentSha256 !== seen) throw new ApiFailure("version_conflict", "內容在其他地方改過了，請重新載入。", false);
  return request("PUT", `/change-plans/${planId}`, { body: { baseVersion, includedPlanItemIds } });
}
export const confirmPlan = (planId: string, body: ConfirmRequest) => request<PlanView>("POST", `/change-plans/${planId}/confirm`, { body });
export const createRevision = (planId: string) => request<Revision>("POST", `/change-plans/${planId}/revisions`);
export const getRevision = (revisionId: string, signal?: AbortSignal) => request<Revision>("GET", `/revisions/${revisionId}`, { signal });
export const captureUrl = (revisionId: string, comparisonId: string, side: "before" | "after") => `${API}/revisions/${revisionId}/captures/${comparisonId}/${side}`;
export const openPreview = (revisionId: string) => request<PreviewView>("POST", `/revisions/${revisionId}/preview`);
export const downloadRevision = ({ revisionId, revisionNumber }: Pick<Revision, "revisionId" | "revisionNumber">) => download(`/revisions/${revisionId}/export.zip`, `revision-${revisionNumber}.zip`);
export const checkRevisionTest = (revisionId: string, signal?: AbortSignal) => request<RevisionTestCheck>("GET", `/revisions/${revisionId}/test-check`, { signal });
export const createRun = (body: CreateRunRequest) => request<RunView>("POST", "/runs", { body });
