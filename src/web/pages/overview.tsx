// 專案總覽：線框 overview、project-rename。
import { useState } from "react";
import type { RunSummary } from "../../shared/generated/api.schema.d.ts";
import type { Project } from "../../shared/generated/project.schema.d.ts";
import { isUncertain, renameProject } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { useProject, type LoadedFacts, type ProjectState } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard, QuietCard } from "../components/decision.tsx";
import { Dialog } from "../components/dialog.tsx";
import { TextField } from "../components/field.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Tag } from "../components/tag.tsx";
import { projectStatus } from "../flow.ts";
import { formatTime } from "../format.ts";
import { pathTo } from "../routes.ts";
import { ChangeHistoryCard } from "./change-parts.tsx";
import { NAME_MAX } from "./site-form.ts";

const PERSONA_STATUS = { draft: "草稿，等你確認", confirmed: "已確認", superseded: "已被取代" };
const TASK_STATUS = { ...PERSONA_STATUS, needs_review: "需重新確認" };

export function OverviewPage({ projectId }: { projectId: string }) {
  const state = useProject(projectId), [renaming, setRenaming] = useState(false);
  if (!state.facts) return <ProjectPending page="overview" state={state} />;
  const { project, personas, tasks, runs } = state.facts, site = pathTo({ page: "site", projectId });
  return (
    <ProjectFrame page="overview" state={state} aside={<NextStep state={state} facts={state.facts} />}>
      <PageHead title="專案總覽" sub={new URL(project.url).host} actions={<><Button onClick={() => setRenaming(true)}>改名</Button><LinkButton to={site} icon="edit">修改專案資料</LinkButton></>} />
      <Card title="目前設定">
        <dl className="facts">
          <div><dt>專案名稱</dt><dd>{project.name ?? "未取名，顯示網址主機名稱"}</dd></div>
          <div><dt>網址</dt><dd>{project.url}</dd></div>
          <div><dt>簡介</dt><dd className="pre">{project.summary}</dd></div>
          <div><dt>人設</dt><dd>{personas ? `6 位・第 ${personas.personaSet.version} 版・${PERSONA_STATUS[personas.personaSet.status]}` : "還沒有產生"}</dd></div>
          <div><dt>任務</dt><dd>{tasks ? `${tasks.taskSpecification.tasks.length} 個・第 ${tasks.taskSpecification.version} 版・${TASK_STATUS[tasks.taskSpecification.status]}` : "還沒有產生"}</dd></div>
        </dl>
      </Card>
      <Card title="歷次測試">{runs.length ? <History runs={runs} /> : <p>還沒有測試。</p>}</Card>
      <ChangeHistoryCard projectId={projectId} />
      {renaming && <Rename project={project} onClose={() => setRenaming(false)} onSaved={(next) => { setRenaming(false); state.apply({ project: next }); }} />}
    </ProjectFrame>
  );
}

/** 帶使用者到目前該處理的頁面；確認與產生都在那一頁進行。 */
function NextStep({ state, facts }: { state: ProjectState; facts: LoadedFacts }) {
  const working = { access: state.jobs.access?.state === "running", personas: state.jobs.personas?.state === "running", tasks: state.jobs.tasks?.state === "running" };
  const { text, page } = projectStatus(facts, working);
  if (page === "run") return <DecisionCard title="有一輪測試正在執行" actions={<LinkButton primary to={pathTo({ page, projectId: state.projectId })}>看進度</LinkButton>}><p>可以查看進度，也可以隨時停止。</p></DecisionCard>;
  if (Object.values(working).some(Boolean)) return <QuietCard title={text}><p>完成後會保存在這個專案。</p></QuietCard>;
  const last = page === "tasks" && facts.tasks?.taskSpecification.status === "confirmed" && facts.runs.filter((r) => r.completeness !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (last) return <DecisionCard title="要再測一次嗎？" actions={<LinkButton primary to={pathTo({ page: "report", projectId: state.projectId, runId: last.runId, part: "retest" })}>準備重新測試</LinkButton>}><p>另開新的一輪，舊報告會保留。開始前會先讓你選要測什麼。</p></DecisionCard>;
  const label = { site: "前往網址與簡介", personas: "前往受測人設", tasks: "前往測試任務" }[page as "site" | "personas" | "tasks"];
  return <DecisionCard title={text} actions={<LinkButton primary to={pathTo({ page, projectId: state.projectId })}>{label}</LinkButton>}><p>從這裡繼續下一步。</p></DecisionCard>;
}

const RUN_STATUS = {
  pending: <Tag icon="clock">準備中</Tag>, running: <Tag tone="active" icon="spinner">測試中</Tag>, stopping: <Tag tone="active" icon="spinner">停止中</Tag>,
  completed: <Tag tone="ok" icon="check">已跑完</Tag>, stopped: <Tag tone="interrupted" icon="pause">已停止</Tag>, failed: <Tag tone="bad" icon="warning">整輪中止</Tag>,
} satisfies Record<RunSummary["status"], unknown>;
const COUNTS = { completed: "完成", not_completed: "未完成", blocked_precondition: "條件不足", execution_error: "執行錯誤", interrupted: "中斷", not_run: "未執行", pending: "等待中" } satisfies Record<keyof RunSummary["counts"], string>;

const History = ({ runs }: { runs: readonly RunSummary[] }) => (
  <>
    <table className="history">
      <thead><tr><th scope="col">時間與測試對象</th><th scope="col">狀態</th><th scope="col">各項結果</th><th scope="col">問題</th><th scope="col"><span className="sr-only">查看</span></th></tr></thead>
      <tbody>
        {runs.map((run) => (
          <tr key={run.runId}>
            <td>{formatTime(run.createdAt)}<small>{run.target.kind === "revision" ? `修改版第 ${run.target.revisionNumber} 版` : "專案網址"}{run.baseRunId && "・重測"}</small></td>
            <td>{RUN_STATUS[run.status]}{run.completeness && <small>{run.completeness === "full" ? "完整" : "部分"}</small>}</td>
            <td>{(Object.keys(COUNTS) as (keyof typeof COUNTS)[]).filter((key) => run.counts[key] > 0).map((key) => `${COUNTS[key]} ${run.counts[key]}`).join("・")}
              {run.needsReviewCount > 0 && <small>其中 {run.needsReviewCount} 項需人工複核</small>}</td>
            <td>{run.issueCount === null ? "尚未分析" : `${run.issueCount} 個`}</td>
            <td>{run.completeness === null
              ? <LinkButton small to={pathTo({ page: "run", projectId: run.projectId, runId: run.runId })}>看進度<span className="sr-only">：{formatTime(run.createdAt)}</span></LinkButton>
              : <LinkButton small to={pathTo({ page: "report", projectId: run.projectId, runId: run.runId })}>看報告<span className="sr-only">：{formatTime(run.createdAt)}</span></LinkButton>}</td>
          </tr>
        ))}
      </tbody>
    </table>
    <p className="footnote">「已跑完」只表示所有項目都跑過，不代表任務都成功。</p>
  </>
);

function Rename({ project, onClose, onSaved }: { project: Project; onClose: () => void; onSaved: (project: Project) => void }) {
  const [name, setName] = useState(project.name ?? ""), { busy, error, run } = useAction();
  return (
    <Dialog title="專案改名" size="small" busy={busy} onClose={onClose} onSubmit={() => void run(async () => onSaved(await renameProject(project.projectId, name.trim() || null)))}
      footer={<><Button busy={busy} onClick={onClose}>取消</Button><Button type="submit" primary busy={busy}>儲存名稱</Button></>}>
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已改名" : "名稱沒有儲存"} live="alert"><p>{error.message}</p></Notice>}
      <TextField label="專案名稱" hint={`最多 ${NAME_MAX} 字`} value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(event) => setName(event.target.value)} />
      <p>留空就顯示網址主機名稱 {new URL(project.url).host}。</p>
      <p className="footnote">只改顯示名稱。已確認的人設、任務與報告都不受影響，名稱也不會送給 Claude。</p>
    </Dialog>
  );
}
