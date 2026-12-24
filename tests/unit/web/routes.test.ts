import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import type { PersonaSetView, Project, RunSummary, TaskSpecView } from "../../../src/shared/generated/api.schema.d.ts";
import { projectFlow, projectStatus, type ProjectFacts } from "../../../src/web/flow.ts";
import { parseRoute, pathTo, PROJECT_PAGES, type ProjectPage, type Route } from "../../../src/web/routes.ts";

const PAGES = Object.keys(PROJECT_PAGES) as ProjectPage[];

test("每個畫面的網址都能還原成同一個畫面", () => {
  const routes: Exclude<Route, { page: "not-found" }>[] = [
    { page: "projects" }, { page: "settings" }, { page: "settings-key" }, { page: "new-project" },
    ...PAGES.map((page) => ({ page, projectId: "prj_demo-1" })),
    ...(["run", "report", "change"] as const).map((page) => ({ page, projectId: "prj_demo-1", runId: "run_a1" })),
    { page: "report", projectId: "prj_demo-1", runId: "run_a1", part: "export" },
    { page: "report", projectId: "prj_demo-1", runId: "run_a1", part: "retest" },
    ...["pln_1", "rev_1", "rev_1/again", "rev_1/test", "rev_1/done"].map((part) => ({ page: "change" as const, projectId: "prj_demo-1", runId: "run_a1", part })),
  ];
  for (const route of routes) expect(parseRoute(pathTo(route))).toEqual(route);
  expect(new Set(routes.map(pathTo)).size).toBe(routes.length);
  expect(parseRoute("/settings/")).toEqual({ page: "settings" });
});

test.each(["/nope", "/projects", "/projects/x", "/projects/prj_1/unknown", "/projects/prj_1/toString", "/projects/prj_1/personas/run_1", "/projects/prj_1/run/abc", "/projects/prj_1/run/run_1/export", "/projects/prj_1/run/run_1/retest", "/projects/prj_1/report/run_1/pln_1", "/projects/prj_1/change/run_1/pln_1/done", "/projects/prj_1/change/run_1/rev_1/x", "/toString", "/projects/prj_%2e%2e/run"])("不認得的網址 %s", (path) => {
  expect(parseRoute(path)).toEqual({ page: "not-found" });
});

describe("選單何時開放", () => {
  const example = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/examples/valid/${path}`, import.meta.url), "utf8"));
  const project: Project = example("project.json"), runs: RunSummary[] = example("api/run-list.response.json").items;
  const personas = (status: string) => ({ personaSet: { status } }) as unknown as PersonaSetView;
  const tasks = (status: string) => ({ taskSpecification: { status } }) as unknown as TaskSpecView;
  const run = (change: Partial<RunSummary>): RunSummary => ({ ...runs[0]!, analysisStatus: "not_started", issueCount: null, ...change });
  const none: ProjectFacts = { project: null, personas: null, tasks: null, runs: [] };
  const open = (facts: Partial<ProjectFacts>, runId?: string) => [...projectFlow({ ...none, ...facts }, runId).open];
  const done = (facts: Partial<ProjectFacts>) => [...projectFlow({ ...none, ...facts }).done];
  const ready = { project, personas: personas("confirmed"), tasks: tasks("confirmed") };

  test("沒有資料時只有總覽與網址", () => expect(open({})).toEqual(["overview", "site"]));
  test("網址可以開啟才有人設", () => {
    expect(open({ project })).toEqual(["overview", "site", "personas"]);
    expect(open({ project: { ...project, accessCheck: { ...project.accessCheck!, status: "login_required" } } })).toEqual(["overview", "site"]);
  });
  test("人設確認才有任務；任務確認才能執行", () => {
    expect(open({ project, personas: personas("draft") })).not.toContain("tasks");
    expect(open({ ...ready, tasks: tasks("needs_review") })).toEqual(["overview", "site", "personas", "tasks"]);
    expect(open(ready)).toEqual(["overview", "site", "personas", "tasks", "run"]);
  });
  test("已有執行紀錄時，任務需重新確認仍可看執行與報告", () => {
    expect(open({ ...ready, tasks: tasks("needs_review"), runs: [run({ status: "running" })] })).not.toContain("report");
    for (const status of ["stopped", "completed", "failed"] as const) expect(open({ ...ready, tasks: tasks("needs_review"), runs: [run({ status })] })).toEqual(["overview", "site", "personas", "tasks", "run", "report"]);
  });
  test("修改介面只在該輪分析完成且有問題時開放", () => {
    const list = [run({ runId: "run_a", status: "completed", analysisStatus: "completed", issueCount: 2 }), run({ runId: "run_b", status: "completed", analysisStatus: "completed", issueCount: 0 }), run({ runId: "run_c", status: "stopped" })];
    expect(open({ ...ready, runs: list })).toContain("change");
    expect(open({ ...ready, runs: list }, "run_a")).toContain("change");
    expect(open({ ...ready, runs: list }, "run_b")).not.toContain("change");
    expect(open({ ...ready, runs: list }, "run_c")).not.toContain("change");
  });
  test("完成的步驟只算已確認或已結束的", () => {
    expect(done({ project, personas: personas("draft") })).toEqual(["site"]);
    expect(done({ ...ready, runs: [run({ status: "running" })] })).toEqual(["site", "personas", "tasks"]);
  });
  test("專案狀態帶使用者到該處理的頁面", () => {
    const idle = { access: false, personas: false, tasks: false }, status = (facts: Partial<ProjectFacts>, working = {}) => projectStatus({ ...none, ...facts }, { ...idle, ...working });
    expect(status({ project: { ...project, accessCheck: null } })).toEqual({ text: "等你檢查網址", page: "site" });
    expect(status({ project: { ...project, accessCheck: { ...project.accessCheck!, status: "login_required" } } })).toEqual({ text: "起始頁需要登入", page: "site" });
    expect(status({ project })).toEqual({ text: "等你產生人設", page: "site" });
    expect(status({ project }, { personas: true })).toEqual({ text: "產生人設中", page: "personas" });
    expect(status({ project, personas: personas("draft"), tasks: tasks("needs_review") }).page).toBe("personas");
    expect(status({ project, personas: personas("confirmed") })).toEqual({ text: "等你產生任務", page: "tasks" });
    expect(status({ ...ready, tasks: tasks("needs_review") }).text).toBe("任務需重新確認");
    expect(status({ ...ready, tasks: tasks("draft") }).text).toBe("等你確認任務");
    expect(status(ready).text).toBe("人設與任務已確認");
    expect(status({ ...ready, runs: [run({ status: "stopping" })] })).toEqual({ text: "測試中", page: "run" });
  });
});
