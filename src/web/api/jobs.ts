// 網址檢查與產生要等幾十秒到數分鐘。放在頁面之外，換到其他頁再回來仍看得到進行中或失敗的狀態。
// 重新整理瀏覽器後這裡會清空；後端會做完並存檔，再送一次相同的請求會接續同一次。
import { useSyncExternalStore } from "react";
import type { ProjectFacts } from "../flow.ts";
import { ApiFailure, checkAccess, generatePersonas, generateTasks } from "./client.ts";
import { loadFacts } from "./facts.ts";

export type JobKind = "access" | "personas" | "tasks";
/** fresh：結束後重新讀到的專案內容，null 表示沒讀到；頁面用過就移除。 */
export type Job = { state: "running" } | { state: "done"; fresh: ProjectFacts | null } | { state: "failed"; error: ApiFailure; fresh?: ProjectFacts | null };

const jobs = new Map<string, Job>(), listeners = new Set<() => void>();
const keyOf = (kind: JobKind, projectId: string) => `${kind}:${projectId}`;
function put(key: string, job: Job | null) {
  if (job) jobs.set(key, job); else jobs.delete(key);
  for (const notify of listeners) notify();
}
const subscribe = (notify: () => void) => { listeners.add(notify); return () => { listeners.delete(notify); }; };

export const useJob = (kind: JobKind, projectId: string): Job | null => useSyncExternalStore(subscribe, () => jobs.get(keyOf(kind, projectId)) ?? null);

function start(kind: JobKind, projectId: string, action: () => Promise<unknown>) {
  const key = keyOf(kind, projectId);
  if (jobs.get(key)?.state === "running") return;
  put(key, { state: "running" });
  const read = () => loadFacts(projectId).catch(() => null);
  void action().then(
    async () => put(key, { state: "done", fresh: await read() }),
    // 失敗也要重新讀取：產生前會重新開啟網址，檢查結果可能已經改變。
    async (error: unknown) => {
      if (error instanceof ApiFailure) return put(key, { state: "failed", error, fresh: await read() });
      put(key, null);
      throw error;
    },
  );
}
export const startAccessCheck = (projectId: string) => start("access", projectId, () => checkAccess(projectId));
export const startPersonas = (projectId: string, baseVersion: number | null) => start("personas", projectId, () => generatePersonas(projectId, baseVersion));
export const startTasks = (projectId: string, baseVersion: number | null) => start("tasks", projectId, () => generateTasks(projectId, baseVersion));

/** 頁面已經顯示新內容：完成的移除，失敗的留著原因。 */
export function settleJob(kind: JobKind, projectId: string) {
  const key = keyOf(kind, projectId), job = jobs.get(key);
  if (job?.state === "done") put(key, null);
  else if (job?.state === "failed") put(key, { state: "failed", error: job.error });
}
/** 使用者已經看過失敗原因並採取下一步。進行中的不受影響。 */
export function dismissJob(kind: JobKind, projectId: string) {
  const key = keyOf(kind, projectId), job = jobs.get(key);
  if (job && job.state !== "running") put(key, null);
}
