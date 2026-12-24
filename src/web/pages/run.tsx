// 執行與停止：線框 run-*。
import { useEffect, useRef, useState } from "react";
import type { RunView } from "../../shared/generated/api.schema.d.ts";
import type { ActionEvent } from "../../shared/generated/run-event.schema.d.ts";
import { getRun, isUncertain } from "../api/client.ts";
import type { RunFeed } from "../api/run-events.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { useProject, type ProjectState } from "../api/use-project.ts";
import { useRun } from "../api/use-run.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard, QuietCard } from "../components/decision.tsx";
import { ConfirmDialog, Dialog } from "../components/dialog.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { COST, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { attemptsOf, Elapsed, LatestScreen, RecentActions, RunBanner, RunMatrix, Segments } from "../components/run-progress.tsx";
import { reasonLabel, STAGE } from "../components/run-text.ts";
import { Empty, Failed, Loading, Working } from "../components/states.tsx";
import { StatusTag, Tag } from "../components/tag.tsx";
import { formatTime } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { analyzeRun, evidenceImageUrl, getReport, stopRun } from "./run-api.ts";

const TITLE = "執行測試";
/** 整輪中止時要做什麼。後端給的說明只是原因名稱，和標題相同。 */
const TO_FIX: Record<string, string> = {
  model_auth_failed: "金鑰無效或沒有權限，請更換金鑰。",
  model_quota_exceeded: "請到 Claude 主控台確認額度。",
  model_unavailable: "請檢查這台電腦的網路。",
  site_unreachable: "請先用一般瀏覽器確認網站能不能開啟。",
  storage_failed: "請確認磁碟還有空間，而且資料夾可以寫入。",
};

/** 沒有指定 runId 時看最近一輪。 */
export function RunPage({ projectId, runId }: { projectId: string; runId?: string | undefined }) {
  const state = useProject(projectId);
  if (!state.facts) return <ProjectPending page="run" state={state} />;
  const id = runId ?? latestRun(state.facts.runs)?.runId;
  if (id) return <RunScreen key={id} runId={id} state={state} />;
  return (
    <ProjectFrame page="run" state={state}>
      <PageHead title={TITLE} />
      <Card title="目前的測試"><Empty title="還沒有測試" action={<LinkButton to={pathTo({ page: "tasks", projectId })}>前往測試任務</LinkButton>}>任務確認後，在測試任務頁按「開始測試」。</Empty></Card>
    </ProjectFrame>
  );
}
const latestRun = <T extends { createdAt: string }>(runs: readonly T[]): T | null => runs.reduce<T | null>((last, run) => (last && last.createdAt >= run.createdAt ? last : run), null);

/** 這一輪不存在、屬於別的專案，或還沒讀到。 */
function RunPending({ feed, state, wrong }: { feed: RunFeed; state: ProjectState; wrong: boolean }) {
  const missing = wrong || feed.error?.code === "not_found";
  return (
    <ProjectFrame page="run" state={state}>
      <PageHead title={missing ? "找不到這一輪測試" : TITLE} />
      {missing ? <Card title="可以這樣做"><p>這一輪可能不在這台電腦上，或網址不完整。</p><div className="row"><LinkButton to={pathTo({ page: "overview", projectId: state.projectId })}>回到專案總覽</LinkButton></div></Card>
        : feed.error ? <Failed title={feed.connection === "closed" ? "讀不到這一輪測試" : "讀不到這一輪測試，正在自動重試"} error={feed.error} onRetry={() => location.reload()} />
        : <Card title="讀取中"><Loading label="讀取測試進度" /></Card>}
    </ProjectFrame>
  );
}

/** 事件只帶狀態，不帶開始與結束時間；缺少時向後端重新讀取，不用這台電腦的時間代替。 */
function useTimes({ run }: RunView) {
  const ended = ["stopped", "completed", "failed"].includes(run.status), missing = ended ? !run.endedAt : run.status !== "pending" && !run.startedAt;
  const { data } = useApi(missing ? `times:${run.runId}:${run.status}` : "times", (signal) => (missing ? getRun(run.runId, signal) : Promise.resolve(null)));
  return { startedAt: run.startedAt ?? data?.run.startedAt ?? null, endedAt: run.endedAt ?? data?.run.endedAt ?? null };
}

function RunScreen({ runId, state }: { runId: string; state: ProjectState }) {
  const feed = useRun(runId), { view } = feed;
  if (!view || view.run.projectId !== state.projectId) return <RunPending feed={feed} state={state} wrong={view !== null} />;
  return <RunStatus feed={feed} view={view} state={state} />;
}

function RunStatus({ feed, view, state }: { feed: RunFeed; view: RunView; state: ProjectState }) {
  const { run, progress } = view, { projectId } = state, { runId } = run, times = useTimes(view), attempts = attemptsOf(view), { counts } = progress, total = attempts.length;
  const [asking, setAsking] = useState(false), [accepted, setAccepted] = useState(false), stop = useAction();
  const active = run.status === "pending" || run.status === "running";
  // 後端已回覆「停止中」，但事件可能晚一點才到。
  const phase = active && accepted ? "stopping" : run.status, going = phase === "pending" || phase === "running";
  const [analysisAccepted, setAnalysisAccepted] = useState(false);
  useEffect(() => setAnalysisAccepted(false), [view.lastEventSeq]);
  const analysis = analysisAccepted ? "running" : run.analysisStatus, analyzing = phase === "completed" && analysis === "running";
  const lost = (going || phase === "stopping" || analyzing) && (feed.connection === "reconnecting" || feed.connection === "closed");
  const { personaSet: { personas }, taskSpecification: { tasks }, target } = run.snapshot;
  const report = pathTo({ page: "report", projectId, runId });

  const [updatedAt, setUpdatedAt] = useState(() => new Date().toISOString());
  useEffect(() => setUpdatedAt(new Date().toISOString()), [view]);

  // 狀態改變時更新選單。
  const before = useRef(phase);
  useEffect(() => {
    if (before.current === phase) return;
    before.current = phase;
    setAsking(false);
    state.reload();
    // 原本按的按鈕已經停用或消失，焦點移到標題。
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.matches(":disabled")) document.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
  }, [phase]);

  // 看著它分析完才自動前往報告；之後再打開這頁不會被帶走。
  const analysisBefore = useRef(run.analysisStatus);
  useEffect(() => {
    if (analysisBefore.current === run.analysisStatus) return;
    analysisBefore.current = run.analysisStatus;
    if (run.status === "completed" && run.analysisStatus === "completed") navigate(report);
  }, [run.analysisStatus]);

  const current = attempts.find((a) => a.attemptId === progress.currentAttemptId) ?? null;
  const personaNumber = current ? personas.findIndex((p) => p.personaId === current.personaId) + 1 : 0, taskNumber = current ? tasks.findIndex((t) => t.taskId === current.taskId) + 1 : 0;
  const personaName = personas[personaNumber - 1]?.name ?? "", taskName = `任務 ${taskNumber}「${tasks[taskNumber - 1]?.name ?? ""}」`;
  const tally = [`已結束 ${counts.finished}`, counts.interrupted > 0 && `中斷 ${counts.interrupted}`, counts.not_run > 0 && `未執行 ${counts.not_run}`].filter(Boolean).join("・");
  const actions = current ? feed.recentActions.filter((a) => a.attemptId === current.attemptId) : [];

  const interrupted = run.stopReason === "app_interrupted" || run.error?.code === "app_interrupted";
  const cause = interrupted ? "上次本工具在測試途中關閉" : reasonLabel(run.error?.code ?? run.stopReason ?? "");
  const title = { pending: "準備開始測試", running: "測試進行中", stopping: "正在停止", stopped: "測試已停止", failed: "測試中止", completed: "測試已跑完" }[phase];
  const spoken = lost ? "進度暫時無法更新，正在重新連線。"
    : phase === "running" && current ? `正在進行第 ${current.order} 項，共 ${total} 項：${personaName}，${taskName}。已結束 ${counts.finished} 項。`
    : phase === "stopping" ? "正在停止，不會再開始新的操作。" : phase === "failed" ? `測試中止：${cause}。${tally}。` : phase === "stopped" ? `測試已停止。${tally}。` : phase === "completed" ? `測試已跑完。${tally}。${ANALYSIS[analysis]}` : `${title}。`;

  const confirmStop = () => stop.run(async () => {
    try { await stopRun(runId); setAccepted(true); setAsking(false); } catch (error) {
      if ((error as { code?: string }).code !== "run_not_active") throw error;
      setAsking(false); // 剛好已經結束，結果會由進度事件送達
    }
  });

  const aside = lost ? <DecisionCard title="一直沒有恢復？" actions={<Button primary onClick={() => location.reload()}>重新整理</Button>}><p>請確認啟動本工具的視窗仍開著，再重新整理。</p></DecisionCard>
    : going ? <QuietCard title="正在測試，不需要操作"><p>可以離開這頁，測試會繼續。關閉本工具則會中斷這一輪。</p></QuietCard>
    : phase === "stopping" ? <QuietCard title="正在停止"><p>停好後可以看部分報告。</p></QuietCard>
    : phase === "stopped" ? <DecisionCard title="接下來要看部分報告嗎？" actions={<LinkButton primary to={report}>看部分報告</LinkButton>}><p>紀錄都已保存。停止後不會自動分析，也不會再產生費用。</p></DecisionCard>
    : phase === "completed" ? <AnalysisStep runId={runId} status={analysis} report={report} onStarted={() => setAnalysisAccepted(true)} />
    : <DecisionCard title="要看保存下來的結果嗎？" actions={<>
        {run.error?.code === "model_auth_failed" ? <LinkButton to={pathTo({ page: "settings" })}>前往 Claude 設定</LinkButton> : <LinkButton to={pathTo({ page: "report", projectId, runId, part: "retest" })}>準備重新測試</LinkButton>}
        <LinkButton primary to={report}>看部分報告</LinkButton>
      </>}><p>這一輪不能接續。{!interrupted && "處理原因後，"}要再測請另開一輪。</p></DecisionCard>;

  return (
    <ProjectFrame page="run" state={state} status={{ pending: "準備測試", running: "測試中", stopping: "停止中", stopped: "測試已停止", failed: "測試中止", completed: "測試已跑完" }[phase]} aside={aside}>
      <PageHead title={title}
        tag={<>{phase === "stopped" && <Tag tone="interrupted" icon="pause">部分結果</Tag>}{phase === "failed" && <Tag tone="bad" icon="warning">整輪中止</Tag>}{target.kind === "revision" && <Tag tone="outline">修改版第 {target.revisionNumber} 版</Tag>}</>}
        sub={phase === "stopping" ? "不會再開始新的操作" : phase === "stopped" ? `由你停止${times.endedAt ? `・${formatTime(times.endedAt)}` : ""}` : phase === "failed" ? (times.endedAt ? formatTime(times.endedAt) : "") : `${personas.length} 位人設 × ${tasks.length} 個任務・依序執行`} />
      <p className="sr-only" role="status" data-run-status>{spoken}</p>

      {lost && <Notice tone="warn" title="進度暫時無法更新"><p>正在重新連線。{analyzing ? "分析" : "測試"}可能仍在執行，下面是最後收到的狀態。</p></Notice>}
      {phase === "failed" && <Notice tone="bad" title={cause}>
        {!interrupted && run.error && TO_FIX[run.error.code] && <p>{TO_FIX[run.error.code]}</p>}
        <p>到目前為止的紀錄都已保存。沒有做完的項目，狀態列在下表。</p>
      </Notice>}

      {phase === "completed" && analysis === "running" && <Card title="問題分析"><Working title="正在整理問題與建議">完成後會自動前往報告。測試結果已經保存。</Working></Card>}
      {phase === "completed" && analysis === "failed" && <AnalysisFailed runId={runId} />}

      {going || phase === "stopping" ? (
        <Card title="目前進度">
          <RunBanner spinning={!lost} small={lost ? "連線中斷" : phase === "stopping" ? "停止中" : "已經過"}
            big={lost ? `最後更新 ${formatTime(updatedAt)}` : phase === "stopping" ? "正在收尾" : <Elapsed since={times.startedAt} />}
            action={phase === "stopping" ? <Button icon="stop" blocked>停止中</Button> : <Button icon="stop" blocked={lost && "連線恢復後才能停止"} onClick={() => { stop.clear(); setAsking(true); }}>停止測試</Button>} />
          <div className="run-count">
            <h3>{phase === "stopping" ? "等待最後一個已送出的操作結束" : current ? `第 ${personaNumber} 位人設・第 ${current.order} 項` : "準備下一項"}</h3>
            <span>已結束 {counts.finished}／{total}{phase !== "stopping" && `・等待中 ${counts.pending}`}</span>
          </div>
          <Segments view={view} />
          {current && (
            <div className="run-now">
              <span className="avatar" aria-hidden="true">{personaNumber}</span>
              {phase === "stopping"
                ? <div><h3>{personaName}・{taskName}</h3><p>已送出的操作無法收回，會保留它的結果。</p></div>
                : <div>
                    <div className="row"><h3>{personaName}</h3>{!lost && <StatusTag status="running" />}</div>
                    <p>{taskName}・{STAGE[progress.stage]}</p>
                    {progress.currentActionCount !== null && <p>已操作 {progress.currentActionCount} 次{progress.currentMaxActions !== null && `，最多 ${progress.currentMaxActions} 次`}</p>}
                  </div>}
            </div>
          )}
        </Card>
      ) : (
        <Card title="這一輪的結果">
          <div className="run-count"><h3>{tally}</h3><span>共 {total} 項</span></div>
          <Segments view={view} />
          {(counts.interrupted > 0 || counts.not_run > 0) && <p className="footnote">中斷的項目不算成功或失敗，未執行的項目沒有任何推測結果。</p>}
        </Card>
      )}

      {phase === "running" && current && <Activity runId={runId} actions={actions} count={progress.currentActionCount} />}
      <Card title={lost ? "最後收到的狀態" : "每一項的狀態"}><RunMatrix view={view} /></Card>

      {asking && going && (
        <Dialog title="要停止這一輪測試嗎？" size="small" busy={stop.busy} onClose={() => setAsking(false)}
          footer={<><Button busy={stop.busy} onClick={() => setAsking(false)}>繼續測試</Button><Button primary busy={stop.busy} blocked={lost && "正在重新連線"} onClick={() => void confirmStop()}>停止測試</Button></>}>
          {stop.error && <Notice tone="bad" title={isUncertain(stop.error) ? "沒有收到回覆，不確定是否已送出停止" : "沒有停止"} live="alert"><p>{stop.error.message}</p>{isUncertain(stop.error) && <p>可以再按一次，不會重複停止。</p>}</Notice>}
          <ul className="bullets">
            <li>已結束的 {counts.finished} 項，結果與畫面都會保留。</li>
            {counts.running > 0 && <li>正在做的這一項會標示「中斷」，不算成功或失敗。</li>}
            <li>剩下 {counts.pending} 項標示「未執行」。</li>
            <li>停止後不能接續；要再測需另開一輪。</li>
          </ul>
        </Dialog>
      )}
    </ProjectFrame>
  );
}

const ANALYSIS: Record<RunView["run"]["analysisStatus"], string> = { not_started: "", running: "正在整理問題與建議。", completed: "分析已完成。", failed: "問題分析沒有完成。" };

/** 失敗原因只寫在分析紀錄裡，進度端點沒有。 */
function AnalysisFailed({ runId }: { runId: string }) {
  const { data } = useApi(`report:${runId}`, (signal) => getReport(runId, signal));
  return <Notice tone="bad" title="問題分析沒有完成">{data?.analysis.message && <p>{data.analysis.message}</p>}<p>測試結果、畫面與點擊紀錄都還在，沒有補寫任何結論。</p></Notice>;
}

/** 測試跑完後的下一步。分析由後端自動開始一次；失敗或沒有開始時才由使用者決定。 */
function AnalysisStep({ runId, status, report, onStarted }: { runId: string; status: RunView["run"]["analysisStatus"]; report: string; onStarted: () => void }) {
  const { busy, error, run } = useAction(), [asking, setAsking] = useState(false);
  const start = () => void run(async () => { try { await analyzeRun(runId); onStarted(); } finally { setAsking(false); } });
  if (status === "running") return <QuietCard title="正在分析，不需要操作"><p>可以離開這頁，分析會繼續。</p><div className="row"><LinkButton small to={report}>先看報告</LinkButton></div></QuietCard>;
  if (status === "completed") return <DecisionCard title="要看這一輪的報告嗎？" actions={<LinkButton primary to={report}>看報告</LinkButton>}><p>「已跑完」只表示所有項目都跑過，不代表任務都成功。</p></DecisionCard>;
  const failed = status === "failed";
  return (
    <>
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到回覆，不確定是否已開始分析" : "沒有開始分析"} live="alert">
        <p>{error.message}</p>{error.code === "api_key_missing" && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}
      </Notice>}
      <DecisionCard title={failed ? "重新分析？" : "分析還沒開始"} actions={<><LinkButton to={report}>先看報告</LinkButton><Button primary={failed} busy={busy} onClick={() => (failed ? start() : setAsking(true))}>{failed ? "重新分析" : "開始分析"}</Button></>}>
        <p>{failed ? `會再次使用 Claude。${COST}不會重跑測試。` : "跑完後會自動分析。如果一直沒有開始，可以手動開始。"}</p>
      </DecisionCard>
      {asking && <ConfirmDialog title="開始分析會產生費用" confirm="開始分析" busy={busy} onConfirm={start} onClose={() => setAsking(false)}><p>會把已保存的操作紀錄與畫面送到 Claude API。{COST}</p></ConfirmDialog>}
    </>
  );
}

/** 進度端點不含過去的操作，所以剛打開或重新整理後，只看得到之後收到的。 */
function Activity({ runId, actions, count }: { runId: string; actions: readonly ActionEvent[]; count: number | null }) {
  const last = actions.at(-1), evidenceId = last && (last.afterEvidenceId ?? last.beforeEvidenceId);
  const waiting = count ? "打開這頁之前的操作不會列在這裡，下一個操作完成後會更新。" : "這一項還沒有操作。";
  return (
    <Card title="最近的操作" actions="只列實際操作紀錄">
      {last && evidenceId ? (
        <div className="run-activity">
          <LatestScreen key={evidenceId} src={evidenceImageUrl(runId, evidenceId)} caption={`${last.phase === "preparation" ? "準備動作" : "操作"} ${last.sequence} ${last.afterEvidenceId ? "之後" : "之前"}的測試畫面${last.afterEvidenceId ? "" : "（沒有操作後畫面）"}`} />
          <RecentActions actions={actions} />
        </div>
      ) : <p className="footnote">{waiting}</p>}
    </Card>
  );
}
