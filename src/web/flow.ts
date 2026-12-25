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

type Working = { access: boolean; personas: boolean; tasks: boolean };
const ACCESS_STATUS = {
  unreachable: "網址打不開", login_required: "起始頁需要登入", access_denied: "網站拒絕存取", human_verification_required: "網站要求真人驗證",
} as const;
const ACTIVE: readonly RunSummary["status"][] = ["pending", "running", "stopping"];
export const activeRun = (runs: readonly RunSummary[]) => runs.find((run) => ACTIVE.includes(run.status)) ?? null;

/** 專案名稱下的一句狀態，以及總覽要帶使用者去的頁面。 */
export function projectStatus({ project, personas, tasks, runs }: ProjectFacts, working: Working): { text: string; page: ProjectPage } {
  const check = project?.accessCheck;
  if (working.access) return { text: "檢查網址中", page: "site" };
  if (working.personas) return { text: "產生人設中", page: "personas" };
  if (working.tasks) return { text: "產生任務中", page: "tasks" };
  if (activeRun(runs)) return { text: "測試中", page: "run" };
  if (!check) return { text: "等你檢查網址", page: "site" };
  if (check.status !== "reachable") return { text: ACCESS_STATUS[check.status], page: "site" };
  if (!personas) return { text: "等你產生人設", page: "site" };
  if (personas.personaSet.status !== "confirmed") return { text: "等你確認人設", page: "personas" };
  if (!tasks) return { text: "等你產生任務", page: "tasks" };
  if (tasks.taskSpecification.status === "needs_review") return { text: "任務需重新確認", page: "tasks" };
  if (tasks.taskSpecification.status !== "confirmed") return { text: "等你確認任務", page: "tasks" };
  return { text: "人設與任務已確認", page: "tasks" };
}
