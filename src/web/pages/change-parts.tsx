// 修改介面各頁共用的卡片。
import type { ReactNode } from "react";
import type { PlanView } from "../../shared/generated/api.schema.d.ts";
import type { Revision } from "../../shared/generated/change.schema.d.ts";
import type { ApiFailure } from "../api/client.ts";
import { useApi } from "../api/use-api.ts";
import type { ProjectState } from "../api/use-project.ts";
import { Link, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { PageHead } from "../components/layout.tsx";
import { ProjectFrame } from "../components/project.tsx";
import { Empty, Failed, Loading } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { formatTime } from "../format.ts";
import { pathTo } from "../routes.ts";
import { listChanges } from "./change-api.ts";
import { CHECK, diffLines, type Numbered, PLAN_STATUS, REVISION_STATUS } from "./change-text.ts";

export type Place = { state: ProjectState; projectId: string; runId: string };
export const changePath = ({ projectId, runId }: Pick<Place, "projectId" | "runId">, part?: string) => pathTo({ page: "change", projectId, runId, ...(part && { part }) });
export const reportPath = ({ projectId, runId }: Pick<Place, "projectId" | "runId">, part?: string) => pathTo({ page: "report", projectId, runId, ...(part && { part }) });

/** 還沒讀到，或找不到。 */
export function Pending({ place, title, error, missing = false, onRetry }: { place: Place; title: string; error: ApiFailure | null; missing?: boolean; onRetry: () => void }) {
  return (
    <ProjectFrame page="change" state={place.state}>
      <PageHead title={title} />
      {missing || error?.code === "not_found"
        ? <Card title="找不到這筆資料"><Empty title="找不到這筆資料" action={<LinkButton to={pathTo({ page: "projects" })}>回到所有專案</LinkButton>}>它可能不屬於這個專案，或網址不完整。</Empty></Card>
        : error ? <Failed title="讀不到資料" error={error} onRetry={onRetry} /> : <Card title="讀取中"><Loading label="讀取資料" /></Card>}
    </ProjectFrame>
  );
}

/** 連回報告；編號與報告的問題清單相同。 */
export const IssueLinks = ({ place, ids, issues }: { place: Place; ids: readonly string[]; issues: Numbered }) => (
  <>{ids.map((id) => { const issue = issues.get(id); return issue && <Link key={id} className="issue-link" to={reportPath(place)} title={issue.title}>問題 {issue.number}</Link>; })}</>
);
export const NotPlanned = ({ items, issues }: { items: PlanView["changePlan"]["notPlanned"]; issues: Numbered }) => (
  <Card title="這次沒有納入">
    <ul className="rows">{items.map(({ issueId, reason }) => { const issue = issues.get(issueId); return <li key={issueId}><div><h3>{issue ? `問題 ${issue.number}　${issue.title}` : "報告中的問題"}</h3><p className="footnote">{reason}</p></div></li>; })}</ul>
  </Card>
);

const CHECK_TAG = { passed: <Tag tone="ok" icon="check">通過</Tag>, failed: <Tag tone="bad" icon="cross">未通過</Tag>, skipped: <Tag icon="dash">沒有執行</Tag> };
export const Checks = ({ checks }: { checks: Revision["checks"] }) => (
  <Card title="基本檢查" actions="不等於重新測試">
    <ul className="rows">{checks.map(({ name, status, message }) => <li key={name}><div><h3>{CHECK[name]}</h3><p className="footnote">{message}</p></div>{CHECK_TAG[status]}</li>)}</ul>
  </Card>
);

const SIGN = { removed: "− 刪除", added: "＋ 新增", same: "", place: "", note: "" };
/** 檔案內容一律當成純文字顯示。 */
export const FileDiff = ({ file, purposes }: { file: Revision["files"][number]; purposes: readonly string[] }) => (
  <Card title={file.path}>
    {purposes.length > 0 && <p className="footnote">{purposes.join("；")}</p>}
    <div className="diff" role="region" aria-label={`${file.path} 的差異`} tabIndex={0}>
      {diffLines(file.unifiedDiff).map(({ kind, text }, i) => <div key={i} className={kind}>{["place", "note"].includes(kind) ? text : <><span className="sign">{SIGN[kind]}</span><code>{text}</code></>}</div>)}
    </div>
  </Card>
);

/** 計畫與修改版的紀錄。給 runId 時只列那一輪；沒有紀錄就不顯示。 */
export function ChangeHistoryCard({ projectId, runId, title = "修改紀錄" }: { projectId: string; runId?: string; title?: string }) {
  const { data, error, reload } = useApi(`changes:${projectId}`, (signal) => listChanges(projectId, signal));
  if (error && !data) return <Card title={title}><Failed title="讀不到修改紀錄" error={error} onRetry={reload} /></Card>;
  const items = data?.items.filter((item) => !runId || item.runId === runId) ?? [];
  if (!items.length) return null;
  const numbers = new Map(data!.items.flatMap((item) => item.revisions.map((r) => [r.revisionId, r.revisionNumber] as const)));
  const basis = (item: (typeof items)[number]): ReactNode => <>{item.baseRevisionId ? `以修改版第 ${numbers.get(item.baseRevisionId) ?? "？"} 版為基礎` : "以原始檔為基礎"}<small><Link to={pathTo({ page: "report", projectId, runId: item.runId })}>看依據的報告</Link></small></>;
  return (
    <Card title={title}>
      <table className="history">
        <thead><tr><th scope="col">版本</th><th scope="col">依據</th><th scope="col">測過的報告</th><th scope="col"><span className="sr-only">操作</span></th></tr></thead>
        <tbody>
          {items.flatMap((item) => item.revisions.length ? item.revisions.map((r) => (
            <tr key={r.revisionId}>
              <td><b>修改版第 {r.revisionNumber} 版</b><small>{formatTime(r.createdAt)}・{REVISION_STATUS[r.status]}</small></td><td>{basis(item)}</td>
              <td>{r.testRunIds.length ? r.testRunIds.map((id, i) => <div key={id}><Link to={pathTo({ page: "report", projectId, runId: id })}>第 {i + 1} 份報告</Link></div>) : "還沒有測過"}</td>
              <td><LinkButton small to={changePath({ projectId, runId: item.runId }, r.revisionId)}>{r.status === "ready" ? "看對照" : r.status === "failed" ? "看原因" : "看進度"}<span className="sr-only">：修改版第 {r.revisionNumber} 版</span></LinkButton></td>
            </tr>
          )) : (
            <tr key={item.planId}>
              <td><b>修改計畫</b><small>{formatTime(item.createdAt)}・{PLAN_STATUS[item.planStatus]}</small></td><td>{basis(item)}</td><td>還沒有修改版</td>
              <td><LinkButton small to={changePath({ projectId, runId: item.runId }, item.planId)}>看計畫</LinkButton></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}
