import { useEffect, useRef } from "react";
import { LinkButton } from "./components/button.tsx";
import { Card } from "./components/card.tsx";
import { PageHead, PageLayout, ProjectLayout } from "./components/layout.tsx";
import { Empty } from "./components/states.tsx";
import { usePathname } from "./navigation.ts";
import { ChangePage } from "./pages/change.tsx";
import { OverviewPage } from "./pages/overview.tsx";
import { PersonasPage } from "./pages/personas.tsx";
import { ProjectsPage } from "./pages/projects.tsx";
import { ReportPage } from "./pages/report.tsx";
import { SettingsPage } from "./pages/settings.tsx";
import { NewProjectPage, SitePage } from "./pages/site.tsx";
import { TasksPage } from "./pages/tasks.tsx";
import { parseRoute, pathTo, PROJECT_PAGES, type ProjectPage } from "./routes.ts";

export function App() {
  const pathname = usePathname();

  // 換頁後把焦點移到新頁面的標題，讀屏軟體與鍵盤使用者才知道已經換頁。第一次載入不移動。
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }, [pathname]);

  return <Page pathname={pathname} />;
}

function Page({ pathname }: { pathname: string }) {
  const route = parseRoute(pathname);
  switch (route.page) {
    case "projects": return <ProjectsPage />;
    // key：在「設定」與「更換金鑰」之間切換時重新開始，不留下前一個畫面的提示。
    case "settings": return <SettingsPage key="settings" />;
    case "settings-key": return <SettingsPage key="settings-key" changing />;
    case "new-project": return <NewProjectPage />;
    case "not-found": return <NotFoundPage />;
    // key：換到另一個專案時重新開始，不留下前一個專案的輸入與提示。
    case "overview": return <OverviewPage key={route.projectId} projectId={route.projectId} />;
    case "site": return <SitePage key={route.projectId} projectId={route.projectId} />;
    case "personas": return <PersonasPage key={route.projectId} projectId={route.projectId} />;
    case "tasks": return <TasksPage key={route.projectId} projectId={route.projectId} />;
    case "report": return <ReportPage key={`${route.projectId}/${route.runId}`} {...route} />;
    case "change": return <ChangePage key={`${route.projectId}/${route.runId}`} {...route} />;
    default: return <NotOpenPage page={route.page} projectId={route.projectId} name="專案" />;
  }
}

/** 還沒做好的頁面：外框與步驟照規格，內容只說明尚未開放，不放假資料。 */
const NotOpenPage = ({ page, projectId, name }: { page: ProjectPage; projectId: string; name: string }) => (
  <ProjectLayout page={page} projectId={projectId} name={name} status="專案功能尚未開放">
    <PageHead title={PROJECT_PAGES[page]} />
    <Card title="尚未開放">
      <Empty title="這一頁還在開發中" action={<LinkButton to={pathTo({ page: "projects" })}>回到所有專案</LinkButton>}>目前可以先完成 Claude 設定。</Empty>
    </Card>
  </ProjectLayout>
);

const NotFoundPage = () => (
  <PageLayout>
    <PageHead title="找不到這個頁面" sub="網址可能打錯，或頁面已經移動" />
    <Card title="可以這樣做">
      <LinkButton to={pathTo({ page: "projects" })}>回到所有專案</LinkButton>
    </Card>
  </PageLayout>
);
