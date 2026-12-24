// 測試報告與匯出：線框 report-*、export-*。內容由 src/report 顯示，這裡負責讀取、分析與下一步。
import { useEffect, useRef, useState } from "react";
import { canAnalyze, Report } from "../../report/index.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { type ApiFailure, isUncertain } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { useProject, type ProjectState } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard, QuietCard } from "../components/decision.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { COST, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Empty, Failed, Loading } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { hasNavigated } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { analyzeRun, downloadReport, evidenceUrl, getReport } from "./change-api.ts";
import { Retest } from "./retest.tsx";
import "./change.css";

const ANALYSIS_POLL = 2000;

export function ReportPage({ projectId, runId, part }: { projectId: string; runId?: string; part?: string }) {
  const state = useProject(projectId);
  if (!state.facts) return <ProjectPending page="report" state={state} />;
  const latest = state.facts.runs.filter((r) => ["completed", "stopped", "failed"].includes(r.status)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const id = runId ?? latest?.runId;
  if (!id) return (
    <ProjectFrame page="report" state={state}>
      <PageHead title="測試報告" />
      <Card title="報告"><Empty title="還沒有報告" action={<LinkButton to={pathTo({ page: "overview", projectId })}>回專案總覽</LinkButton>}>至少一輪測試結束後，才會有報告。</Empty></Card>
    </ProjectFrame>
  );
  return <RunReport key={id} state={state} runId={id} part={part} />;
}

function RunReport({ state, runId, part }: { state: ProjectState; runId: string; part: string | undefined }) {
  const { projectId } = state, { data, error, loading, reload, setData } = useApi(`report:${runId}`, (signal) => getReport(runId, signal));
  const running = data?.analysis.status === "running";
  // 分析在後端進行，這裡只查詢狀態；讀取失敗也會繼續查，恢復連線後自動更新。
  useEffect(() => {
    if (!running || loading) return;
    const timer = setTimeout(reload, ANALYSIS_POLL);
    return () => clearTimeout(timer);
  }, [running, loading]);

  const title = part === "export" ? "匯出報告" : part === "retest" ? "重新測試" : "測試報告";
  if (!data || data.run.projectId !== projectId) return (
    <ProjectFrame page="report" state={state}>
      <PageHead title={title} />
      {data || error?.code === "not_found" ? <Card title="找不到這筆資料"><Empty title="找不到這一輪的報告" action={<LinkButton to={pathTo({ page: "overview", projectId })}>回專案總覽</LinkButton>}>它可能不屬於這個專案，或網址不完整。</Empty></Card>
        : error?.code === "run_not_finished" ? <Card title="報告"><Empty title="這一輪還沒結束" action={<LinkButton to={pathTo({ page: "run", projectId, runId })}>看進度</LinkButton>}>測試結束或停止後，才會有報告。</Empty></Card>
        : error ? <Failed title="讀不到這份報告" error={error} onRetry={reload} /> : <Card title="讀取中"><Loading label="讀取報告" /></Card>}
    </ProjectFrame>
  );
  if (part === "retest") return <Retest page="report" state={state} base={data} back={pathTo({ page: "overview", projectId })} />;
  return part === "export" ? <ExportView state={state} data={data} /> : <ReportView state={state} data={data} error={error} reload={reload} onAnalysis={(analysis) => { setData({ ...data, analysis }); state.reload(); }} />;
}

type ViewProps = { state: ProjectState; data: RunExport; error: ApiFailure | null; reload: () => void; onAnalysis: (analysis: RunExport["analysis"]) => void };

function ReportView({ state, data, error, reload, onAnalysis }: ViewProps) {
  const { projectId } = state, { runId } = data.run, { analysis } = data, box = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false), analyzing = useAction(), at = pathTo({ page: "report", projectId, runId, part: "export" });

  // 標題由報告元件顯示，這裡補上換頁時要用的焦點與分頁名稱。
  useEffect(() => {
    document.title = "測試報告｜ProdVigator";
    const heading = box.current!.querySelector("h1")!;
    heading.tabIndex = -1;
    if (hasNavigated() && document.activeElement === document.body) heading.focus({ preventScroll: true });
  }, []);

  const start = () => void analyzing.run(async () => { try { onAnalysis(await analyzeRun(runId)); } finally { setAsking(false); } });
  const issues = analysis.status === "completed" ? analysis.issues.length : 0, revision = data.run.snapshot.target.kind === "revision";
  const aside = analysis.status === "running" ? undefined
    : analysis.status === "completed" ? issues > 0
      ? <DecisionCard title="接下來要做什麼？" actions={<><LinkButton to={at}>匯出報告</LinkButton><LinkButton primary to={pathTo({ page: "change", projectId, runId })}>{revision ? "再次修改" : "準備修改介面"}</LinkButton></>}>
          <p>{revision ? "可以請 AI 依這份報告，針對這個修改版提出新的修改計畫；也可以直接匯出報告與建議。" : "有網站的靜態原始碼時，可以請 AI 提出修改計畫；沒有也能直接匯出報告與建議。"}</p>
        </DecisionCard>
      : <DecisionCard title="要匯出這份報告嗎？" actions={<LinkButton primary to={at}>匯出報告</LinkButton>}><p>沒有問題可引用時，無法產生修改計畫。</p></DecisionCard>
    : !canAnalyze(data) ? <DecisionCard title="要匯出這份報告嗎？" actions={<LinkButton primary to={at}>匯出報告</LinkButton>}><p>沒有任何任務得出「完成」或「未完成」的結果，所以沒有可以分析的紀錄。</p></DecisionCard>
    : analysis.status === "failed"
      ? <DecisionCard title="重新分析？" actions={<><LinkButton to={at}>先匯出</LinkButton><Button primary busy={analyzing.busy} onClick={start}>重新分析</Button></>}><p>會再次使用 Claude。{COST}不會重跑測試。</p></DecisionCard>
      : <DecisionCard title={data.completeness === "partial" ? "要分析已完成的部分嗎？" : "要分析這一輪嗎？"} actions={<><LinkButton to={at}>直接匯出</LinkButton><Button primary onClick={() => setAsking(true)}>開始分析</Button></>}>
          <ul><li>會使用 Claude。{COST}</li><li>只分析已有的紀錄，不推測未執行的項目。</li><li>不分析也能匯出報告。</li></ul>
        </DecisionCard>;

  return (
    <ProjectFrame page="report" state={state} status={analysis.status === "running" ? "正在分析" : analysis.status === "failed" ? "分析沒有完成" : undefined} aside={aside}>
      {error && <Failed title="讀不到最新內容，以下是最後讀到的" error={error} onRetry={reload} />}
      {analyzing.error && <AnalyzeProblem error={analyzing.error} onReload={() => { analyzing.clear(); reload(); }} />}
      <div ref={box} className="report-box">
        <Report data={data} imageUrl={(evidence) => evidenceUrl(runId, evidence.evidenceId)} imageHelp="圖片檔可能已被移走或損壞，其他內容不受影響。" headerActions={<LinkButton icon="download" to={at}>匯出</LinkButton>} />
      </div>
      {asking && (
        <ConfirmDialog title="開始分析會產生費用" confirm="開始分析" busy={analyzing.busy} onClose={() => setAsking(false)} onConfirm={start}>
          <p>會把已保存的操作紀錄與畫面送到 Claude API。{COST}</p>
        </ConfirmDialog>
      )}
    </ProjectFrame>
  );
}

function AnalyzeProblem({ error, onReload }: { error: ApiFailure; onReload: () => void }) {
  if (isUncertain(error)) return <Notice tone="warn" title="沒有收到結果，不確定是否已開始分析" live="alert"><p>{error.message}恢復後請先重新讀取，不要直接再按一次。</p><Button small onClick={onReload}>重新讀取</Button></Notice>;
  const key = ["api_key_missing", "api_key_rejected"].includes(error.code);
  return <Notice tone={key ? "warn" : "bad"} title="沒有開始分析" live="alert"><p>{error.message}</p>{key && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}</Notice>;
}

// ---- 匯出 ----

function ExportView({ state, data }: { state: ProjectState; data: RunExport }) {
  const { projectId } = state, { runId } = data.run, { busy, error, run } = useAction(), [done, setDone] = useState("");
  const partial = data.completeness === "partial", unanalyzed = data.analysis.status !== "completed";
  const get = (kind: "zip" | "json") => { setDone(""); void run(async () => { await downloadReport(runId, kind); setDone(`${kind.toUpperCase()} 已交給瀏覽器下載。`); }); };
  return (
    <ProjectFrame page="report" state={state} aside={<QuietCard title="匯出不會使用 Claude"><p>不需要金鑰，也不會產生費用。</p></QuietCard>}>
      <PageHead title="匯出報告" sub="檔案會下載到你的電腦" tag={partial && <Tag tone="interrupted" icon="pause">部分報告</Tag>} actions={<LinkButton to={pathTo({ page: "report", projectId, runId })}>回報告</LinkButton>} />
      {error && <DownloadProblem title="匯出失敗，原有資料仍保留" error={error} />}
      {busy && <Notice title="正在檢查並打包" live="status"><p>畫面較多時需要一點時間。</p></Notice>}
      {partial ? <Notice tone="warn" title="這是部分報告"><p>匯出檔會標明中斷與未執行的項目{unanalyzed && "，以及目前還沒有分析結果"}。</p></Notice>
        : unanalyzed && <Notice tone="warn" title="這份報告還沒有分析結果"><p>匯出檔只有測試結果、操作與畫面，沒有問題清單。</p></Notice>}
      <p className="message" role="status">{done}</p>
      <Card title="完整報告包（ZIP）" actions={<Button primary icon="download" busy={busy} onClick={() => get("zip")}>下載 ZIP</Button>}>
        <p>可離線開啟的網頁報告、操作紀錄，以及所有畫面證據。適合分享與保存。</p>
        <p className="quote unzip">先解壓縮，再開啟資料夾裡的 report.html。直接在壓縮檔裡開啟會看不到圖片。</p>
      </Card>
      <Card title="結構化紀錄（JSON）" actions={<Button icon="download" busy={busy} onClick={() => get("json")}>下載 JSON</Button>}>
        <p>設定、人設、任務、結果、操作與問題的資料檔，給其他工具讀取。不含圖片。</p>
      </Card>
      <Card title="匯出內容的檢查">
        <ul className="bullets"><li>匯出前會檢查引用與圖片是否完整。</li><li>匯出前會搜尋金鑰與測試密碼，找到就中止。</li><li>畫面截圖可能包含網站上的公開或個人資料，分享前請自行檢查。</li></ul>
      </Card>
    </ProjectFrame>
  );
}

const SHOWN = 8;
/** 下載失敗。後端把看得懂的原因放在 details，逐條列出。 */
export function DownloadProblem({ title, error }: { title: string; error: ApiFailure }) {
  const reasons = [...new Set(error.details.map((d) => d.message))];
  return (
    <Notice tone="bad" title={title} live="alert">
      <p>{reasons.length ? "沒有產生檔案，原因：" : error.message}</p>
      {reasons.length > 0 && <ul className="bullets">{reasons.slice(0, SHOWN).map((text) => <li key={text}>{text}</li>)}</ul>}
      {reasons.length > SHOWN && <p>另外還有 {reasons.length - SHOWN} 項。</p>}
    </Notice>
  );
}
