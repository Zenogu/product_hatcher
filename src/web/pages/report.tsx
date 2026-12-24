// 測試報告頁：外框、分析狀態與下一步；報告內容由 src/report 呈現。線框 report-analyzing、report-analysis-failed、report-partial*。
import { useEffect, useRef, useState } from "react";
import { canAnalyze, Report } from "../../report/index.ts";
import type { RunView } from "../../shared/generated/api.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { isUncertain } from "../api/client.ts";
import type { RunFeed } from "../api/run-events.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { useProject, type ProjectState } from "../api/use-project.ts";
import { useRun } from "../api/use-run.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard, QuietCard } from "../components/decision.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { COST, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Empty, Failed, Loading } from "../components/states.tsx";
import { hasNavigated } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { analyzeRun, evidenceImageUrl, getReport } from "./run-api.ts";
import { latestRun, RunPending } from "./run.tsx";

const TITLE = "測試報告", ENDED = ["stopped", "completed", "failed"];

/** 沒有指定 runId 時看最近結束的一輪。 */
export function ReportPage({ projectId, runId }: { projectId: string; runId?: string | undefined }) {
  const state = useProject(projectId);
  if (!state.facts) return <ProjectPending page="report" state={state} />;
  const id = runId ?? latestRun(state.facts.runs.filter((run) => ENDED.includes(run.status)))?.runId;
  if (id) return <ReportScreen key={id} runId={id} state={state} />;
  return (
    <ProjectFrame page="report" state={state}>
      <PageHead title={TITLE} />
      <Card title="報告"><Empty title="還沒有報告" action={<LinkButton to={pathTo({ page: "overview", projectId })}>回到專案總覽</LinkButton>}>測試跑完或停止後，才會有報告。</Empty></Card>
    </ProjectFrame>
  );
}

function ReportScreen({ runId, state }: { runId: string; state: ProjectState }) {
  const feed = useRun(runId), { view } = feed;
  if (!view || view.run.projectId !== state.projectId) return <RunPending page="report" feed={feed} state={state} wrong={view !== null} />;
  if (ENDED.includes(view.run.status)) return <EndedReport feed={feed} view={view} state={state} />;
  return (
    <ProjectFrame page="report" state={state} aside={<DecisionCard title="測試還沒結束" actions={<LinkButton primary to={pathTo({ page: "run", projectId: state.projectId, runId })}>看進度</LinkButton>}><p>跑完或停止後，這裡會顯示報告。</p></DecisionCard>}>
      <PageHead title={TITLE} />
      <Card title="報告"><Empty title="這一輪還在執行">結束後才會產生報告。</Empty></Card>
    </ProjectFrame>
  );
}

const SPOKEN = { not_started: "", running: "正在整理問題與建議。", completed: "分析完成，問題清單已更新。", failed: "問題分析沒有完成。" };

function EndedReport({ feed, view, state }: { feed: RunFeed; view: RunView; state: ProjectState }) {
  const { runId, analysisStatus } = view.run, { data, error, loading, reload } = useApi(`report:${runId}`, (signal) => getReport(runId, signal));
  // 分析狀態改變後重新讀取整份報告；問題清單只用後端給的，不由事件拼湊。
  const seen = useRef(analysisStatus);
  useEffect(() => { if (seen.current !== analysisStatus) { seen.current = analysisStatus; reload(); state.reload(); } }, [analysisStatus]);

  // 報告元件有自己的主標題，換頁後的焦點與分頁名稱在這裡補上。
  const ready = data !== null;
  useEffect(() => {
    if (!ready) return;
    document.title = `${TITLE}｜ProdVigator`;
    const heading = document.querySelector<HTMLElement>("h1");
    heading?.setAttribute("tabindex", "-1");
    if (hasNavigated() && document.activeElement === document.body) heading?.focus({ preventScroll: true });
  }, [ready]);

  const lost = feed.connection === "reconnecting" || feed.connection === "closed";
  return (
    <ProjectFrame page="report" state={state} status={{ not_started: "尚未分析", running: "分析中", completed: "分析完成", failed: "分析沒有完成" }[analysisStatus]}
      aside={data && <NextStep data={data} onStarted={reload} />}>
      <p className="sr-only" role="status" data-run-status>{SPOKEN[analysisStatus]}</p>
      {lost && analysisStatus === "running" && <Notice tone="warn" title="進度暫時無法更新" live="status"><p>正在重新連線。分析可能仍在進行，下面是最後收到的內容。</p></Notice>}
      {!data && <PageHead title={TITLE} />}
      {error && <Failed title={data ? "讀不到最新內容，以下是最後讀到的" : "讀不到這份報告"} error={error} onRetry={reload} />}
      {!data && loading && <Card title="讀取中"><Loading label="讀取報告" /></Card>}
      {data && <Report data={data} imageUrl={(evidence) => evidenceImageUrl(runId, evidence.evidenceId)} />}
    </ProjectFrame>
  );
}

function NextStep({ data, onStarted }: { data: RunExport; onStarted: () => void }) {
  const { run, analysis } = data, [asking, setAsking] = useState(false), { busy, error, run: act } = useAction();
  const start = () => act(async () => {
    try { await analyzeRun(run.runId); } finally { setAsking(false); }
    onStarted();
  });
  const problem = error && (
    <Notice tone="bad" title={isUncertain(error) ? "沒有收到回覆，不確定是否已開始分析" : "沒有開始分析"} live="alert">
      <p>{error.message}</p>
      {error.code === "api_key_missing" && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}
      {isUncertain(error) && <Button small onClick={onStarted}>重新讀取</Button>}
    </Notice>
  );
  if (analysis.status === "running") return <QuietCard title="正在分析，不需要操作"><p>可以離開這頁，分析會繼續。</p></QuietCard>;
  if (analysis.status === "completed") return <QuietCard title="分析已完成"><p>報告已保存在這個專案，可以隨時回來看。</p></QuietCard>;
  if (analysis.status === "failed") return (
    <>
      {problem}
      <DecisionCard title="重新分析？" actions={<Button primary busy={busy} onClick={() => void start()}>重新分析</Button>}><p>會再次使用 Claude。{COST}不會重跑測試。</p></DecisionCard>
    </>
  );
  if (run.status === "completed" && !error) return (
    <DecisionCard title="分析還沒開始" actions={<Button busy={busy} onClick={() => setAsking(true)}>開始分析</Button>}>
      <p>測試跑完後會自動分析。如果一直沒有開始，可以手動開始。</p>
      {asking && <AnalyzeDialog busy={busy} onConfirm={() => void start()} onClose={() => setAsking(false)} />}
    </DecisionCard>
  );
  const possible = canAnalyze(data);
  return (
    <>
      {problem}
      <DecisionCard title={possible ? "要分析已完成的部分嗎？" : "這一輪無法分析"} actions={<Button primary busy={busy} blocked={!possible} onClick={() => setAsking(true)}>開始分析</Button>}>
        {possible
          ? <ul><li>會使用 Claude。{COST}</li><li>只分析已有的紀錄，不推測未執行的項目。</li></ul>
          : <p>沒有任何任務得出完成或未完成的結果，所以沒有可以分析的紀錄。</p>}
      </DecisionCard>
      {asking && <AnalyzeDialog busy={busy} onConfirm={() => void start()} onClose={() => setAsking(false)} />}
    </>
  );
}

const AnalyzeDialog = ({ busy, onConfirm, onClose }: { busy: boolean; onConfirm: () => void; onClose: () => void }) => (
  <ConfirmDialog title="開始分析會產生費用" confirm="開始分析" busy={busy} onConfirm={onConfirm} onClose={onClose}>
    <p>會把已保存的操作紀錄與畫面送到 Claude API。{COST}</p>
  </ConfirmDialog>
);
