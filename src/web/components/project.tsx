// 專案頁面共用的外框與提示。
import type { ReactNode } from "react";
import { projectDisplayName } from "../../shared/chart-data.ts";
import type { ProjectState } from "../api/use-project.ts";
import { projectFlow, projectStatus } from "../flow.ts";
import { pathTo, PROJECT_PAGES, type ProjectPage } from "../routes.ts";
import { Button, LinkButton } from "./button.tsx";
import { Card } from "./card.tsx";
import { DecisionCard } from "./decision.tsx";
import { PageHead, PageLayout, ProjectLayout } from "./layout.tsx";
import { Notice } from "./notice.tsx";
import { Failed, Loading } from "./states.tsx";

type FrameProps = { page: ProjectPage; state: ProjectState; /** 覆蓋專案名稱下的狀態 */ status?: string | undefined; dirty?: boolean; aside?: ReactNode; children: ReactNode };

/** 已經讀到資料的專案頁面。重新讀取失敗時保留最後內容並說明。 */
export function ProjectFrame({ page, state, status, dirty = false, aside, children }: FrameProps) {
  const { facts, projectId, jobs, error, reload } = state;
  if (!facts) return null;
  const running = (kind: keyof typeof jobs) => jobs[kind]?.state === "running";
  const working = { access: running("access"), personas: running("personas"), tasks: running("tasks") };
  return (
    <ProjectLayout page={page} projectId={projectId} name={projectDisplayName(facts.project)} status={status ?? projectStatus(facts, working).text}
      flow={projectFlow(facts)} saved={dirty ? "尚未儲存" : "已儲存"} aside={aside}>
      {error && <Failed title="讀不到最新內容，以下是最後讀到的" error={error} onRetry={reload} />}
      {children}
    </ProjectLayout>
  );
}

/** 還沒讀到，或專案不存在。 */
export function ProjectPending({ page, state: { error, projectId, reload } }: { page: ProjectPage; state: ProjectState }) {
  if (error?.code === "not_found") return (
    <PageLayout>
      <PageHead title="找不到這筆資料" sub="專案可能不在這台電腦上，或網址不完整" />
      <Card title="可以這樣做"><LinkButton to={pathTo({ page: "projects" })}>回到所有專案</LinkButton></Card>
    </PageLayout>
  );
  return (
    <ProjectLayout page={page} projectId={projectId} name="專案" status={error ? "讀不到資料" : "讀取中"}>
      <PageHead title={PROJECT_PAGES[page]} />
      {error ? <Failed title="讀不到這個專案" error={error} onRetry={reload} /> : <Card title="讀取中"><Loading label="讀取專案" /></Card>}
    </ProjectLayout>
  );
}

export const COST = "費用由你的 Claude 帳號支付，這裡無法預估金額。";

/** 使用 Claude 之前的提醒。 */
export const NoKeyNotice = ({ children }: { children: string }) => (
  <Notice tone="warn" title="還沒連接 Claude 帳號">
    <p>{children}</p>
    <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>
  </Notice>
);

/** 別處已經改過：不覆蓋、不自動重送，由使用者載入最新內容。 */
export const ConflictNotice = ({ subject, action }: { subject: string; action: string }) => (
  <Notice tone="warn" title={`這份${subject}在其他地方改過了`} live="alert">
    <p>為了避免蓋掉較新的內容，剛才的{action}沒有送出。請載入最新內容再看一次。</p>
  </Notice>
);
export const ConflictDecision = ({ onLoad }: { onLoad: () => void }) => (
  <DecisionCard title="載入最新內容" actions={<Button primary onClick={onLoad}>載入最新內容</Button>}>
    <p>載入後，請重新檢視內容再繼續。</p>
  </DecisionCard>
);
