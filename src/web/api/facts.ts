import type { ProjectFacts } from "../flow.ts";
import { ApiFailure, getPersonaSet, getProject, getTaskSpec, listRuns } from "./client.ts";

/** 專案存在時，其他資料「找不到」表示還沒建立（或這個版本的本機服務還沒有這項功能）。 */
const orNull = <T,>(value: Promise<T>): Promise<T | null> => value.catch((error: unknown) => {
  if (error instanceof ApiFailure && error.code === "not_found") return null;
  throw error;
});

/** 依序讀取：後端讀專案時會順便更新人設與任務的狀態，後讀的一定是更新後的。前一項沒有，後一項就不會有。 */
export async function loadFacts(projectId: string, signal?: AbortSignal): Promise<ProjectFacts> {
  const project = await getProject(projectId, signal);
  const personas = await orNull(getPersonaSet(projectId, signal));
  const tasks = personas && await orNull(getTaskSpec(projectId, signal));
  const runs = tasks && await orNull(listRuns(projectId, signal));
  return { project, personas, tasks, runs: runs?.items ?? [] };
}
