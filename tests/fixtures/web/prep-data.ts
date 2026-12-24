// 準備階段的契約測試資料：以契約範例為底，每一筆都通過格式驗證。
import { readFileSync } from "node:fs";
import type { PersonaSetView, Project, RunSummary, Task, TaskSpecView } from "../../../src/shared/generated/api.schema.d.ts";
import { checked, FIXTURE_MARK } from "./contract.ts";

const example = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/examples/valid/${path}`, import.meta.url), "utf8"));
const SHA = "a".repeat(64), AT = "2026-12-24T02:00:05Z";
export const PROJECT_ID = "prj_demo";

type Check = NonNullable<Project["accessCheck"]>;
export const access = (status: Check["status"], message = "測試用的檢查說明。"): Check =>
  ({ status, checkedAt: AT, finalUrl: status === "unreachable" ? null : "https://library.example/", screenshotPath: status === "reachable" ? "projects/prj_demo/access.png" : null, message });
export const project = (change: Partial<Project> = {}): Project => checked("project.schema.json", {
  ...example("project.json"), name: null, url: "https://library.example/", summary: `${FIXTURE_MARK}：這是社區圖書館的網站，主要給附近居民使用。希望他們能自己查到開放時間、預約親子活動，以及查詢目前借了哪些書。`,
  accessCheck: access("reachable"), ...change,
});

const NAMES = ["初次使用的居民", "仔細閱讀的家長", "常來借書的讀者", "不熟電腦的長者", "趕時間的上班族", "謹慎的志工"];
const GOALS = ["第一次來，想知道開放時間", "想替孩子找週末活動", "想快速查自己借了什麼", "想報名活動，怕按錯", "午休時想把事情辦完", "想幫別人確認資訊"];
export function personas(change: Partial<PersonaSetView["personaSet"]> = {}, problems: string[] = []): PersonaSetView {
  const { personaSet } = example("api/persona-set.response.json");
  const status = change.status ?? "draft";
  return checked("api.schema.json#/$defs/personaSetView", {
    personaSet: {
      ...personaSet, personas: personaSet.personas.map((p: object, i: number) => ({ ...p, name: NAMES[i], goal: GOALS[i] })), assumptions: ["簡介沒有提到語言，假設使用者都看得懂中文。"],
      confirmation: status === "confirmed" ? { confirmedAt: AT, contentSha256: SHA } : null, ...change,
    },
    contentSha256: SHA, diversityCheck: { passed: problems.length === 0, problems },
  });
}

export const TASKS: Task[] = example("task-specification.confirmed.json").tasks.map((task: Task) => ({
  ...task, maxActions: 30, noProgressLimit: 4, startConditions: { ...task.startConditions, startUrl: "https://library.example/" }, allowedScope: { ...task.allowedScope, origins: ["https://library.example"] },
}));
type Spec = TaskSpecView["taskSpecification"];
export const review = (kind: Spec["reviewItems"][number]["kind"], taskId: string, message: string, source: "model" | "program" = "program"): Spec["reviewItems"][number] => ({ reviewItemId: `rvi_${kind.replaceAll("_", "-")}-${taskId.slice(4)}`, kind, source, taskId, message });
export function tasks(change: Partial<Spec> = {}): TaskSpecView {
  const status = change.status ?? "draft";
  return checked("api.schema.json#/$defs/taskSpecView", {
    taskSpecification: {
      ...example("task-specification.confirmed.json"), tasks: TASKS, reviewItems: [], status, confirmation: status === "confirmed" ? { confirmedAt: AT, contentSha256: SHA } : null, ...change,
    },
    contentSha256: SHA,
  });
}
export const RUNS: RunSummary[] = example("api/run-list.response.json").items;
