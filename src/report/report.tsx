import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { projectDisplayName } from "../shared/chart-data.ts";
import type { Evidence } from "../shared/generated/evidence.schema.d.ts";
import type { RunExport } from "../shared/generated/run-export.schema.d.ts";
import { Charts } from "./charts.tsx";
import { AttemptDetail, IssueDetail } from "./detail.tsx";
import { CHANGED, reasonLabel } from "./labels.ts";
import { indexReport, resultOf, type Filter, type ReportIndex } from "./model.ts";
import { Context, DashedTag, Icon, localTime, Note, type Detail } from "./parts.tsx";
import { Settings } from "./settings.tsx";
import { Summary } from "./summary.tsx";
import "./report.css";

export type ReportProps = {
  data: RunExport;
  /** 證據圖片的位址；線上用 getEvidenceImage 端點，離線用相對路徑。 */
  imageUrl: (evidence: Evidence) => string;
  /** 圖片讀不到時的補充說明。 */
  imageHelp?: string;
  /** 標題右側的按鈕，例如匯出。離線報告不提供。 */
  headerActions?: ReactNode;
};

const TABS = [["summary", "摘要"], ["clicks", "點擊圖"], ["density", "Agent 點擊密度"], ["settings", "測試設定"]] as const;
type Tab = (typeof TABS)[number][0];

/** 換成另一輪資料時整個重新開始，不留下上一輪的篩選與選取。 */
export const Report = (props: ReportProps) => <Content key={props.data.run.runId} {...props} />;

function Content({ data, imageUrl, imageHelp, headerActions }: ReportProps) {
  const report = useMemo(() => indexReport(data), [data]);
  const [tab, setTab] = useState<Tab>("summary");
  const [details, setDetails] = useState<Detail[]>([]);
  const [filter, setFilter] = useState<Filter>(report.everything);
  const [group, setGroup] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null), opener = useRef<HTMLElement | null>(null), depth = useRef(0);
  const detail = details.at(-1);

  const open = (next: Detail) => {
    if (details.length === 0) opener.current = document.activeElement as HTMLElement | null;
    setDetails([...details, next]);
  };
  // 打開細節時焦點移到標題；回到清單時回到原本的按鈕。
  useEffect(() => {
    if (details.length > 0) root.current?.querySelector<HTMLElement>(".detail h2")?.focus();
    else if (depth.current > 0) opener.current?.focus();
    if (details.length > 0) root.current?.scrollIntoView();
    depth.current = details.length;
  }, [details]);

  const issue = detail?.kind === "issue" ? report.issues.find((i) => i.issueId === detail.id) : undefined;
  const attempt = detail?.kind === "attempt" ? report.attemptById.get(detail.id) : undefined;
  const { run } = data, { target } = run.snapshot;
  return (
    <Context value={{ report, imageUrl, imageHelp, open }}>
      <div className="uxt-report" ref={root}>
        <header className="head">
          <div>
            <h1>
              測試報告<DashedTag>AI 模擬</DashedTag>
              {data.completeness === "partial" && <span className="tag dg"><Icon name="pause" />部分報告</span>}
              {run.comparison && <span className="tag ln">重新測試</span>}
              {target.kind === "revision" && <span className="tag ln">修改版第 {target.revisionNumber} 版</span>}
            </h1>
            <p className="sub">{projectDisplayName(run.snapshot.project)}・{localTime(run.startedAt ?? run.createdAt)}</p>
          </div>
          {headerActions && <div className="row">{headerActions}</div>}
        </header>
        {detail && (
          <div className="detail" key={`${details.length}-${detail.id}`}>
            <p className="gap"><button type="button" className="link" onClick={() => setDetails(details.slice(0, -1))}>{details.length > 1 ? "回上一頁" : tab === "summary" ? "回摘要" : "回圖表"}</button></p>
            {issue && <IssueDetail issue={issue} />}
            {attempt && <AttemptDetail attempt={attempt} />}
          </div>
        )}
        <div hidden={!!detail}>
          <nav className="row tabs" aria-label="報告分頁">
            {TABS.map(([id, name]) => <button type="button" className={`btn s${tab === id ? " p" : ""}`} key={id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{name}</button>)}
          </nav>
          {tab === "summary" && <><Notices report={report} /><Summary /></>}
          {(tab === "clicks" || tab === "density") && <>
            {data.completeness === "partial" && <Note icon="info" title={run.stopReason === "user_stopped" ? "只包含停止前真實發生的點擊" : "只包含中止前真實發生的點擊"}><p>中斷項目的點擊也會計入，因為它確實發生過。</p></Note>}
            <Charts mode={tab} filter={filter} setFilter={setFilter} selected={group} select={setGroup} />
          </>}
          {tab === "settings" && <Settings />}
        </div>
        {(detail || tab !== "summary") && <footer className="sm muted">{data.disclaimer}</footer>}
      </div>
    </Context>
  );
}

function Notices({ report }: { report: ReportIndex }) {
  const { run, analysis, completeness, disclaimer } = report.data, { target } = run.snapshot;
  const count = (result: string) => report.attempts.filter((a) => resultOf(a) === result).length;
  const interrupted = count("interrupted"), notRun = count("not_run"), total = report.attempts.length;
  const changed = run.comparison?.changedSettings ?? [], others = changed.filter((c) => c !== "test_target" || target.kind !== "revision");
  const ending = `${total} 項中有 ${total - interrupted - notRun} 項得出結果，${interrupted} 項中斷，${notRun} 項未執行。`;
  return (
    <>
      {run.stopReason === "user_stopped" && <Note tone="wa" icon="pause" title="你在途中停止了這一輪"><p>{ending}</p></Note>}
      {run.stopReason && run.stopReason !== "user_stopped" && (
        <Note tone="ba" icon="alert" title="這一輪中途中止"><p>原因：{run.error ? run.error.code === "app_interrupted" ? reasonLabel("app_interrupted") : `${reasonLabel(run.error.code)}。${run.error.message}` : reasonLabel(run.stopReason)}</p><p>{ending}</p></Note>
      )}
      {completeness === "partial" && analysis.status === "completed" && <Note tone="wa" icon="info" title="只依已完成的部分分析"><p>中斷 {interrupted} 項、未執行 {notRun} 項沒有納入，結論可能不完整。</p></Note>}
      {target.kind === "revision" && (
        <Note icon="info" title="這一輪測的是本機預覽，不是正式網址"><p>{run.comparison && others.length === 0 && "沿用上一輪的人設與任務，只有測試對象不同。"}預覽不能登入，連到外部服務的功能可能失敗。</p></Note>
      )}
      {others.length > 0 && <Note tone="wa" icon="info" title="這一輪和上一輪的條件不同"><p>不同之處：{changed.map((c) => CHANGED[c]).join("、")}。兩輪結果不適合直接比較。</p></Note>}
      <Note icon="info" title="這是 AI 模擬測試，不是真人結果"><p>{disclaimer}</p></Note>
      {analysis.status === "running" && <div role="status"><Note tone="wa" icon="spin" title="正在整理問題與建議"><p>結果與操作紀錄已可查看，問題清單完成後會出現在這裡。</p></Note></div>}
      {analysis.status === "completed" && analysis.message && <Note icon="info" title="有些 AI 提出的內容沒有列出"><p>{analysis.message}</p></Note>}
      {analysis.status === "failed" && <Note tone="ba" icon="alert" title="問題分析沒有完成"><p>{analysis.message}</p><p>測試結果、畫面與點擊圖都還在，沒有補寫任何結論。</p></Note>}
    </>
  );
}
