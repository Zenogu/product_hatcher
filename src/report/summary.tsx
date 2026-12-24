import type { ReactNode } from "react";
import type { TaskAttempt } from "../shared/generated/task-attempt.schema.d.ts";
import { previewLabel, RESULT, reviewLabel, type Result } from "./labels.ts";
import { canAnalyze, invalidRows, resultOf, type InvalidRow, type NumberedIssue, type ReportIndex } from "./model.ts";
import { DashedTag, ResultTag, SeverityTag, useReport } from "./parts.tsx";

export function Summary() {
  const { report } = useReport();
  const { analysis } = report.data;
  const review = report.attempts.filter((a) => a.reviewReasons.length > 0);
  return (
    <>
      <Results />
      <Issues />
      {analysis.status === "completed" && analysis.observations.length > 0 && (
        <section className="card">
          <div className="bar"><h2>待驗證觀察（{analysis.observations.length}）</h2><DashedTag>待驗證觀察</DashedTag></div>
          <p className="sm muted gap">這些只是 AI 的推測，沒有列為問題，也沒有等級。</p>
          <div className="stack">
            {analysis.observations.map((o) => (
              <article className="box stack t" key={o.observationId}>
                <h3>{o.title}</h3>
                <p>{o.description}</p>
                <p className="sm">為什麼還不能確定：{o.whyUnverified}</p>
                <p className="sm">怎麼驗證：{o.howToVerify}</p>
                <div className="row">{report.attemptsOf(o.relatedAttemptIds).map((a) => <PathButton key={a.attemptId} attempt={a} />)}</div>
              </article>
            ))}
          </div>
        </section>
      )}
      {review.length > 0 && (
        <section className="card">
          <div className="bar"><h2>需人工複核的項目（{review.length}）</h2><DashedTag>需人工複核</DashedTag></div>
          <div className="stack">
            {review.map((a) => (
              <article className="box stack t" key={a.attemptId}>
                <h3>{report.attemptName(a)}</h3>
                <p className="sm">列為「{RESULT[resultOf(a)]}」，但原因不確定：{a.reviewReasons.map(reviewLabel).join("；")}。</p>
                {a.previewLimits.length > 0 && <p className="sm">當時遇到：{a.previewLimits.map(previewLabel).join("；")}。</p>}
                <p className="sm">請看當時的畫面後自行判斷。</p>
                <div className="row"><PathButton attempt={a} /></div>
              </article>
            ))}
          </div>
          <p className="sm muted after">這些項目不會單獨用來判定「阻斷」問題。</p>
        </section>
      )}
      <Invalid />
    </>
  );
}

function PathButton({ attempt }: { attempt: TaskAttempt }) {
  const { report, open } = useReport();
  return <button type="button" className="btn s" onClick={() => open({ kind: "attempt", id: attempt.attemptId })}>看操作路徑<span className="sr">：{report.attemptName(attempt)}</span></button>;
}

function Results() {
  const { report, open } = useReport();
  const { attempts, personas, tasks } = report;
  const count = (r: Result) => attempts.filter((a) => resultOf(a) === r).length;
  const shown = (Object.keys(RESULT) as Result[]).filter((r) => !["interrupted", "not_run"].includes(r) || count(r) > 0);
  return (
    <section className="card">
      <div className="bar"><h2>每位人設的結果</h2><span className="muted sm">選一項可看操作路徑</span></div>
      <dl className="counts">
        {shown.map((r) => <div className="quote" key={r}><dt className="sm muted">{RESULT[r]}</dt><dd className="big">{count(r)}／{attempts.length}</dd></div>)}
      </dl>
      <table>
        <caption className="sr">每位人設在每個任務的結果</caption>
        <thead><tr><th scope="col">人設</th>{tasks.map((t, i) => <th scope="col" key={t.taskId}>{i + 1}. {t.name}</th>)}</tr></thead>
        <tbody>
          {personas.map((p) => (
            <tr key={p.personaId}>
              <th scope="row">{p.name}</th>
              {tasks.map((t) => {
                const a = attempts.find((x) => x.personaId === p.personaId && x.taskId === t.taskId);
                return (
                  <td key={t.taskId}>
                    {a && (
                      <button type="button" className="cell" onClick={() => open({ kind: "attempt", id: a.attemptId })}>
                        <span className="sr">{report.attemptName(a)}：</span><ResultTag result={resultOf(a)} />
                        {a.reviewReasons.length > 0 && <DashedTag>需人工複核</DashedTag>}
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const uniq = (xs: string[]) => [...new Set(xs)];
export function issueScope(report: ReportIndex, issue: NumberedIssue): string {
  const hit = report.attemptsOf(issue.affectedAttemptIds), names = uniq(hit.map((a) => a.personaId)).map((id) => report.personaName.get(id));
  const tasks = report.tasks.flatMap((t, i) => (hit.some((a) => a.taskId === t.taskId) ? [i + 1] : []));
  // 用歸因於這個問題的操作所在畫面；重現步驟的第一步可能還在別頁。
  const screen = report.groupName.get(report.evidenceById.get(report.actionById.get(issue.relatedActionIds[0])?.beforeEvidenceId ?? "")?.screenGroupId ?? "");
  return [screen, `任務 ${tasks.join("、")}`, `${names.length} 位人設：${names.join("、")}`].filter(Boolean).join("・");
}

function Issues() {
  const { report, open } = useReport();
  const { data: { analysis, run }, issues } = report;
  const text = (body: ReactNode) => <section className="card"><div className="bar"><h2>問題清單</h2></div>{body}</section>;
  if (analysis.status === "running") return text(<p>正在整理，完成後會出現在這裡。測試結果、操作路徑與點擊圖已可查看。</p>);
  if (analysis.status === "failed") return text(<p>問題分析沒有完成，所以沒有問題清單。測試結果、操作路徑與點擊圖仍可查看。</p>);
  if (analysis.status === "not_started") {
    return text(<p>
      {!canAnalyze(report.data) ? "目前沒有問題清單。沒有任何任務得出完成或未完成的結果，所以沒有可以分析的紀錄。"
        : run.stopReason === "user_stopped" ? "目前沒有問題清單，因為停止後不會自動分析。點擊圖與操作路徑仍可查看。"
        : "目前沒有問題清單，因為還沒有進行分析。點擊圖與操作路徑仍可查看。"}
    </p>);
  }
  return (
    <section className="card">
      <div className="bar"><h2>問題清單（{issues.length}）</h2>{issues.length > 0 && <span className="muted sm">人數只指這 {report.personas.length} 位模擬人設</span>}</div>
      {issues.length === 0 && <p>這一輪沒有找到有證據支持的問題。{run.comparison ? "這不代表先前的問題一定已解決。" : "這不代表網站沒有問題，也不代表真人都能順利完成。"}</p>}
      <div className="stack">
        {issues.map((issue) => (
          <article className="box issue" key={issue.issueId}>
            <span className="num o">{issue.number}</span>
            <div><h3>{issue.title}</h3><p className="sm muted">{issueScope(report, issue)}</p></div>
            <SeverityTag severity={issue.severity} />
            <button type="button" className="btn s" onClick={() => open({ kind: "issue", id: issue.issueId })}>看證據<span className="sr">：{issue.title}</span></button>
          </article>
        ))}
      </div>
    </section>
  );
}

function Invalid() {
  const { report } = useReport();
  const rows = invalidRows(report.attempts);
  if (rows.length === 0) return null;
  return (
    <section className="card">
      <div className="bar"><h2>沒有有效結果的項目（{rows.reduce((n, r) => n + r.attempts.length, 0)}）</h2></div>
      <table>
        <thead><tr><th scope="col">狀態</th><th scope="col">項目</th><th scope="col">原因</th></tr></thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              <td><ResultTag result={row.result} /></td>
              <td>{invalidItems(report, row).map((line) => <div key={line}>{line}</div>)}</td>
              <td>{row.reason}{row.message && <div className="sm muted">{row.message}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sm muted after">這些項目不會列為介面問題。</p>
    </section>
  );
}
/** 依任務合併人設：兩位以內列名字，更多就寫人數。 */
function invalidItems(report: ReportIndex, row: InvalidRow): string[] {
  return report.tasks.flatMap((t) => {
    const names = row.attempts.filter((a) => a.taskId === t.taskId).map((a) => report.personaName.get(a.personaId));
    return names.length ? [`${names.length > 2 ? `${names.length} 位人設` : names.join("、")}・${t.name}`] : [];
  });
}
