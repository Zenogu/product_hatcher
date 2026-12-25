// 執行、停止、分析與報告用到的請求。錯誤處理與格式同 api/client.ts。
import type { Analysis } from "../../shared/generated/analysis.schema.d.ts";
import type { CreateRunRequest, RunView } from "../../shared/generated/api.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { projectDisplayName } from "../../shared/chart-data.ts";
import { API, ApiFailure, listProjects, listRuns, request } from "../api/client.ts";
import { activeRun } from "../flow.ts";

export const createRun = (body: CreateRunRequest) => request<RunView>("POST", "/runs", { body });
/** 重複呼叫結果相同；真正停下以進度事件的 stopped 為準。 */
export const stopRun = (runId: string) => request<RunView>("POST", `/runs/${runId}/stop`);
export const analyzeRun = (runId: string) => request<Analysis>("POST", `/runs/${runId}/analysis`);
export const getReport = (runId: string, signal?: AbortSignal) => request<RunExport>("GET", `/runs/${runId}/report`, { signal });
export const evidenceImageUrl = (runId: string, evidenceId: string) => `${API}/runs/${runId}/evidence/${evidenceId}`;

export type ActiveRun = { projectId: string; projectName: string; runId: string };
/** 一次只能跑一輪，但清單是依專案分開的，所以逐一查看。 */
export async function findActiveRun(signal?: AbortSignal): Promise<ActiveRun | null> {
  const { items } = await listProjects(signal);
  const found = await Promise.all(items.map(async (project) => {
    const runs = await listRuns(project.projectId, signal).catch((error: unknown) => {
      if (error instanceof ApiFailure && error.code === "not_found") return { items: [] };
      throw error;
    });
    const run = activeRun(runs.items);
    return run && { projectId: project.projectId, projectName: projectDisplayName(project), runId: run.runId };
  }));
  return found.find((run) => run !== null) ?? null;
}
