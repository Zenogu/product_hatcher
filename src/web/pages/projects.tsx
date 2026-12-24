// 所有專案：線框 projects-empty、projects。
import { projectDisplayName } from "../../shared/chart-data.ts";
import { getSettings, listProjects } from "../api/client.ts";
import { useApi } from "../api/use-api.ts";
import { LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { PageHead, PageLayout } from "../components/layout.tsx";
import { Empty, Failed, Loading } from "../components/states.tsx";
import { pathTo } from "../routes.ts";
import { SettingsSummary } from "./settings.tsx";

const NewProject = () => <LinkButton primary icon="plus" to={pathTo({ page: "new-project" })}>新增專案</LinkButton>;

export function ProjectsPage() {
  const projects = useApi("projects", listProjects), items = projects.data?.items ?? [];
  const { data: settings, error, loading, reload } = useApi("settings", getSettings);
  return (
    <PageLayout>
      <PageHead title="所有專案" sub="專案只存在這台電腦・沒有取名的專案顯示網址主機名稱"
        actions={<><LinkButton to={pathTo({ page: "settings" })} icon="settings">Claude 設定</LinkButton>{items.length > 0 && <NewProject />}</>} />
      <Card title="專案清單">
        {projects.loading && !projects.data && <Loading label="讀取專案清單" />}
        {projects.error && <Failed title="讀不到專案清單" error={projects.error} onRetry={projects.reload} />}
        {projects.data && items.length === 0 && <Empty title="還沒有專案" action={<NewProject />}>準備好網址和幾句簡介，就能開始第一次測試。</Empty>}
        {items.length > 0 && (
          <ul className="rows">
            {items.map((project) => {
              const name = projectDisplayName(project), { host } = new URL(project.url);
              return (
                <li key={project.projectId}>
                  <div><h3>{name}</h3><p className="footnote clamp">{name !== host && `${host}・`}{project.summary}</p></div>
                  <LinkButton small to={pathTo({ page: "overview", projectId: project.projectId })}>開啟<span className="sr-only"> {name}</span></LinkButton>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <Card title="這台電腦的狀態">
        {loading && !settings && <Loading label="讀取這台電腦的狀態" />}
        {error && <Failed title="讀不到這台電腦的狀態" error={error} onRetry={reload} />}
        {settings && <SettingsSummary settings={settings} />}
      </Card>
    </PageLayout>
  );
}
