// 網址與畫面的對應。只有這裡知道網址長什麼樣子，其他地方一律用 pathTo()。

/** 左側選單的七個專案頁面，順序與名稱依 docs/ux/flow.md。 */
export const PROJECT_PAGES = {
  overview: "專案總覽",
  site: "網址與簡介",
  personas: "受測人設",
  tasks: "測試任務",
  run: "執行測試",
  report: "測試報告",
  change: "修改介面",
} as const;
export type ProjectPage = keyof typeof PROJECT_PAGES;

export type Route =
  | { page: "projects" | "settings" | "settings-key" | "new-project" | "not-found" }
  /** runId 只用在 run、report、change；沒有就代表最近一輪。 */
  | { page: ProjectPage; projectId: string; runId?: string };

const FIXED: Record<string, Route> = {
  "/": { page: "projects" },
  "/settings": { page: "settings" },
  "/settings/key": { page: "settings-key" },
  "/projects/new": { page: "new-project" },
};
// ID 格式同 contracts/schemas/common.schema.json。
const PROJECT = /^\/projects\/(prj_[A-Za-z0-9-]{1,40})(?:\/([a-z]+)(?:\/(run_[A-Za-z0-9-]{1,40}))?)?$/;
const WITH_RUN: readonly string[] = ["run", "report", "change"];

export function parseRoute(pathname: string): Route {
  const path = pathname.replace(/(.)\/+$/, "$1");
  if (Object.hasOwn(FIXED, path)) return FIXED[path]!;
  const [, projectId, page = "overview", runId] = PROJECT.exec(path) ?? [];
  if (!projectId || !Object.hasOwn(PROJECT_PAGES, page) || (runId && !WITH_RUN.includes(page))) return { page: "not-found" };
  return { page: page as ProjectPage, projectId, ...(runId && { runId }) };
}

export function pathTo(route: Exclude<Route, { page: "not-found" }>): string {
  if (!("projectId" in route)) return Object.keys(FIXED).find((path) => FIXED[path]!.page === route.page)!;
  const base = `/projects/${route.projectId}`;
  return route.page === "overview" ? base : [base, route.page, route.runId].filter(Boolean).join("/");
}
