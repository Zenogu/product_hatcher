import { getSettings } from "../api/client.ts";
import { useApi } from "../api/use-api.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { PageHead, PageLayout } from "../components/layout.tsx";
import { Empty, Failed, Loading } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { pathTo } from "../routes.ts";
import { SettingsSummary } from "./settings.tsx";

/** 專案清單由 T09 接上；目前只有這台電腦的狀態是真實資料。 */
export function ProjectsPage() {
  const { data: settings, error, loading, reload } = useApi("settings", getSettings);
  return (
    <PageLayout>
      <PageHead title="所有專案" sub="專案只存在這台電腦" actions={<LinkButton to={pathTo({ page: "settings" })} icon="settings">Claude 設定</LinkButton>} />
      <Card title="專案清單" tag={<Tag>尚未開放</Tag>}>
        <Empty title="新增專案的功能還在開發中" action={<Button primary icon="plus" blocked="尚未開放">新增專案</Button>}>可以先完成 Claude 設定。</Empty>
      </Card>
      <Card title="這台電腦的狀態">
        {loading && !settings && <Loading label="讀取這台電腦的狀態" />}
        {error && <Failed title="讀不到這台電腦的狀態" error={error} onRetry={reload} />}
        {settings && <SettingsSummary settings={settings} />}
      </Card>
    </PageLayout>
  );
}
