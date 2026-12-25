import { useLayoutEffect } from "react";
import type { ProjectFacts } from "../flow.ts";
import type { ApiFailure } from "./client.ts";
import { loadFacts } from "./facts.ts";
import { settleJob, useJob, type Job, type JobKind } from "./jobs.ts";
import { useApi } from "./use-api.ts";

export type LoadedFacts = ProjectFacts & { project: NonNullable<ProjectFacts["project"]> };
export type ProjectState = {
  projectId: string;
  facts: LoadedFacts | null;
  error: ApiFailure | null;
  jobs: Record<JobKind, Job | null>;
  reload: () => void;
  /** 儲存後立刻換上後端回傳的內容，再重新讀取受影響的其他資料。 */
  apply: (change: Partial<ProjectFacts>) => void;
};

/** 一個專案的全部準備資料，以及進行中的檢查與產生。 */
export function useProject(projectId: string): ProjectState {
  const { data, error, reload, setData } = useApi(projectId, (signal) => loadFacts(projectId, signal));
  const jobs = { access: useJob("access", projectId), personas: useJob("personas", projectId), tasks: useJob("tasks", projectId) };

  // 在畫面更新前換上新內容，才不會閃過「還沒有人設」。
  useLayoutEffect(() => {
    for (const kind of ["access", "personas", "tasks"] as const) {
      const job = jobs[kind];
      if (!job || job.state === "running" || job.fresh === undefined) continue;
      settleJob(kind, projectId);
      if (job.fresh) setData(job.fresh);
      reload(); // 取消可能更早送出、內容較舊的讀取
    }
  });

  const apply = (change: Partial<ProjectFacts>) => { if (data) setData({ ...data, ...change }); reload(); };
  return { projectId, facts: data as LoadedFacts | null, error, jobs, reload, apply };
}
