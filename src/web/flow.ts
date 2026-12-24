// 左側選單何時開放、步驟列哪些已完成。規則依 docs/ux/flow.md。
import type { PersonaSetView, Project, RunSummary, TaskSpecView } from "../shared/generated/api.schema.d.ts";
import type { ProjectPage } from "./routes.ts";

/** 步驟列的名稱與選單略有不同；總覽不在步驟內。 */
export const STEPS: readonly { page: ProjectPage; label: string }[] = [
  { page: "site", label: "網址與簡介" },
  { page: "personas", label: "受測人設" },
  { page: "tasks", label: "測試任務" },
  { page: "run", label: "執行測試" },
  { page: "report", label: "查看報告" },
  { page: "change", label: "修改介面（選用）" },
];

/** 還沒建立或還沒讀到的資料給 null。 */
export type ProjectFacts = { project: Project | null; personas: PersonaSetView | null; tasks: TaskSpecView | null; runs: readonly RunSummary[] };
export type ProjectFlow = { open: ReadonlySet<ProjectPage>; done: ReadonlySet<ProjectPage> };

const ENDED: readonly RunSummary["status"][] = ["stopped", "completed", "failed"];

/** runId 是正在看的那一輪；「修改介面」只看該輪。沒有指定時，任一輪符合即可。 */
export function projectFlow({ project, personas, tasks, runs }: ProjectFacts, runId?: string): ProjectFlow {
  const reachable = project?.accessCheck?.status === "reachable";
  const personasConfirmed = personas?.personaSet.status === "confirmed";
  const tasksConfirmed = tasks?.taskSpecification.status === "confirmed";
  const ended = runs.some((run) => ENDED.includes(run.status));
  const seen = runId ? runs.filter((run) => run.runId === runId) : runs;
  const analyzed = seen.filter((run) => run.analysisStatus === "completed");
  const pick = (rules: Partial<Record<ProjectPage, boolean>>) => new Set((Object.keys(rules) as ProjectPage[]).filter((page) => rules[page]));
  return {
    open: pick({
      overview: true, site: true,
      personas: reachable,
      tasks: personasConfirmed,
      run: tasksConfirmed || runs.length > 0,
      report: ended,
      change: analyzed.some((run) => (run.issueCount ?? 0) > 0),
    }),
    done: pick({ site: reachable, personas: personasConfirmed, tasks: tasksConfirmed, run: ended, report: analyzed.length > 0 }),
  };
}
