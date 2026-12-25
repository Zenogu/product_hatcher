import { useState } from "react";
import type { ActionEvent } from "../shared/generated/action-event.schema.d.ts";
import type { TaskAttempt } from "../shared/generated/task-attempt.schema.d.ts";
import { actionResult, actionText, previewLabel, reviewLabel, stopLabel, VERDICT } from "./labels.ts";
import { reasonOf, resultOf, type NumberedIssue } from "./model.ts";
import { DashedTag, ResultTag, SeverityTag, Shot, StepShot, useReport } from "./parts.tsx";

/** 不在步驟裡的證據畫面，收合起來供核對。 */
function MoreEvidence({ title, ids }: { title: string; ids: string[] }) {
  const { report } = useReport();
  const [open, setOpen] = useState(false);
  if (ids.length === 0) return null;
  return (
    <details className="more" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{title}（{ids.length}）</summary>
      {open && <div className="g2">{ids.map((id) => <Shot key={id} evidence={report.evidenceById.get(id)} alt={`證據畫面：${report.groupName.get(report.evidenceById.get(id)?.screenGroupId ?? "") ?? "準備階段"}`} />)}</div>}
    </details>
  );
}

export function IssueDetail({ issue }: { issue: NumberedIssue }) {
  const { report, open } = useReport();
  const steps = issue.reproductionSteps, [index, setIndex] = useState(steps.length - 1);
  const action = report.actionById.get(steps[index]!.actionId);
  const covered = steps.flatMap((s) => { const a = report.actionById.get(s.actionId); return a ? [a.beforeEvidenceId, a.afterEvidenceId] : []; });
  return (
    <>
      <section className="card">
        <div className="bar"><span className="num o">{issue.number}</span><h2 tabIndex={-1}>{issue.title}</h2><SeverityTag severity={issue.severity} /></div>
        <div className="stack">
          <div><h3>觀察到的事</h3><p>{issue.observedFact}</p></div>
          <div><h3>影響</h3><p>{issue.impact}</p></div>
          {issue.possibleCause && <div><h3>可能的原因 <DashedTag>推測</DashedTag></h3><p>{issue.possibleCause}</p><p className="sm muted">這是 AI 的推測，還沒有經過確認。</p></div>}
          <div><h3>建議</h3><p>{issue.recommendation}</p></div>
        </div>
      </section>
      <section className="card">
        <div className="bar"><h2>重現步驟</h2>{action && <span className="muted sm">{report.attemptName(action)}</span>}</div>
        <ol className="stack t">
          {steps.map((s, i) => {
            const a = report.actionById.get(s.actionId);
            return (
              <li className={`li${i === index ? " on" : ""}`} key={i}>
                <span className="num">{i + 1}</span>
                <div><h3>{s.text}</h3><p className="sm muted">{a ? `${actionText(a)}：${actionResult(a)}` : "找不到這一步的紀錄"}</p></div>
                <button type="button" className="btn s r" aria-pressed={i === index} onClick={() => setIndex(i)}>看畫面<span className="sr">：第 {i + 1} 步</span></button>
              </li>
            );
          })}
        </ol>
      </section>
      <section className="card">
        <div className="bar"><h2>第 {index + 1} 步的畫面證據</h2></div>
        {action && (
          <div className="g2">
            <div><p className="sm cap">操作前</p><StepShot action={action} side="before" /></div>
            <div><p className="sm cap">操作後{action.stateChanged === false && "（沒有改變）"}</p><StepShot action={action} side="after" /></div>
          </div>
        )}
        <MoreEvidence title="其他證據畫面" ids={issue.evidenceIds.filter((id) => !covered.includes(id))} />
      </section>
      <section className="card">
        <div className="bar"><h2>受影響的人設</h2><span className="muted sm">只指這 {report.personas.length} 位模擬人設</span></div>
        {report.attemptsOf(issue.affectedAttemptIds).map((a) => (
          <div className="li" key={a.attemptId}>
            <span className="av" aria-hidden="true">{report.personas.findIndex((p) => p.personaId === a.personaId) + 1}</span>
            <h3>{report.attemptName(a)}</h3>
            <span className="r row"><ResultTag result={resultOf(a)} /><button type="button" className="btn s" onClick={() => open({ kind: "attempt", id: a.attemptId })}>操作路徑<span className="sr">：{report.attemptName(a)}</span></button></span>
          </div>
        ))}
      </section>
    </>
  );
}

const CHECK = { met: "符合", not_met: "不符合", not_checked: "沒有檢查" };
const CLAIM = { completed: "完成", gave_up: "做不到", blocked: "缺少條件" };

export function AttemptDetail({ attempt: a }: { attempt: TaskAttempt }) {
  const { report, open } = useReport();
  const task = report.tasks.find((t) => t.taskId === a.taskId)!, limits = report.data.run.snapshot.limits;
  const start = a.startConditionCheck, report_ = a.personaReport, started = a.scheduleStatus !== "not_run";
  const agrees = report_ && ((report_.claim === "completed" && a.outcome === "completed") || (report_.claim === "gave_up" && a.outcome === "not_completed") || (report_.claim === "blocked" && a.outcome === "blocked_precondition"));
  const actions = report.actionsOf(a.attemptId, "task"), preparation = report.actionsOf(a.attemptId, "preparation");
  const cited = [...new Set([...(a.judgment?.criteria.flatMap((c) => c.evidenceIds) ?? []), ...(a.judgment?.blockedEvidenceIds ?? [])])];
  return (
    <>
      <section className="card">
        <div className="bar">
          <h2 tabIndex={-1}>{report.attemptName(a)}</h2>
          <span className="row r">{report.issues.filter((i) => i.affectedAttemptIds.includes(a.attemptId)).map((i) => <button type="button" className="btn s" key={i.issueId} onClick={() => open({ kind: "issue", id: i.issueId })}>相關問題 {i.number}</button>)}</span>
        </div>
        <dl className="kv">
          <dt>結果</dt><dd><ResultTag result={resultOf(a)} /></dd>
          <dt>原因</dt><dd>{reasonOf(a)}{a.outcomeMessage && <div className="sm muted">{a.outcomeMessage}</div>}</dd>
          {a.stopReason && a.stopReason !== a.outcomeReason && <><dt>為什麼停下</dt><dd>{stopLabel(a.stopReason)}</dd></>}
          {a.outcome === "not_completed" && <><dt>需人工複核</dt><dd>{a.reviewReasons.length ? a.reviewReasons.map(reviewLabel).join("；") : "不需要"}</dd></>}
          {a.previewLimits.length > 0 && <><dt>預覽的限制</dt><dd>{a.previewLimits.map(previewLabel).join("；")}</dd></>}
          {started && <>
            <dt>操作次數</dt><dd>{a.actionCount} 次，最多 {task.maxActions} 次</dd>
            <dt>準備動作</dt><dd>{a.preparationActionCount} 次，最多 {limits.maxPreparationActions} 次（登入等準備另計，不算在操作次數內）</dd>
            <dt>起始條件</dt><dd>{CHECK[start.status]}{start.message && `：${start.message}`}{start.unverified.length > 0 && <div className="sm muted">程式無法檢查：{start.unverified.join("；")}</div>}</dd>
          </>}
          {report_ && !agrees && <><dt>人設的說法</dt><dd>人設回報「{CLAIM[report_.claim]}」：{report_.explanation}<div className="sm muted">這是人設自己的說法，和結果不同，不當成證據。</div></dd></>}
        </dl>
        {started && (
          <div className="box stack t after">
            <h3>成功條件</h3>
            {task.successCriteria.map((c) => {
              const hit = a.judgment?.criteria.find((x) => x.criterionId === c.criterionId);
              return (
                <div key={c.criterionId}>
                  <p className="sm">{c.description}：<b>{hit ? VERDICT[hit.verdict] : "沒有判定"}</b></p>
                  {hit && <p className="sm muted">判斷依據：{hit.rationale}{hit.quote && `（畫面文字：「${hit.quote}」）`}</p>}
                </div>
              );
            })}
            {a.judgment?.blockedRationale && <p className="sm">條件不足的依據：{a.judgment.blockedRationale}</p>}
            {a.judgmentStatus === "failed" && <p className="sm">判定沒有完成，沒有補寫任何結論。</p>}
          </div>
        )}
        <MoreEvidence title="判斷依據的畫面" ids={cited} />
        <MoreEvidence title="起始條件的畫面" ids={start.evidenceIds} />
      </section>
      <section className="card">
        <div className="bar"><h2>操作路徑</h2><span className="muted sm">逐步查看當時保存的畫面</span></div>
        {actions.length > 0 ? <Path actions={actions} /> : <p>{started ? "這個任務沒有操作紀錄。" : "這個任務沒有執行，所以沒有操作紀錄。"}</p>}
      </section>
      {preparation.length > 0 && (
        <section className="card">
          <div className="bar"><h2>準備動作</h2><span className="muted sm">登入等準備，不列入點擊統計</span></div>
          <Path actions={preparation} />
        </section>
      )}
    </>
  );
}
function Path({ actions }: { actions: ActionEvent[] }) {
  const [index, setIndex] = useState(0), [side, setSide] = useState<"before" | "after">("before");
  const action = actions[index]!;
  return (
    <>
      <div className="row gap" role="group" aria-label="選擇操作前或操作後">
        {(["before", "after"] as const).map((s) => <button type="button" className="chip" key={s} aria-pressed={side === s} onClick={() => setSide(s)}>{s === "before" ? "操作前" : "操作後"}</button>)}
      </div>
      <div className="stage"><StepShot action={action} side={side} /></div>
      <div className="row center after">
        <button type="button" className="btn s" disabled={index === 0} onClick={() => setIndex(index - 1)}>上一步</button>
        <span aria-live="polite">第 {index + 1} 步，共 {actions.length} 步</span>
        <button type="button" className="btn s" disabled={index === actions.length - 1} onClick={() => setIndex(index + 1)}>下一步</button>
      </div>
      <ol className="stack t after">
        {actions.map((x, i) => (
          <li key={x.actionId}>
            <button type="button" className={`li step${i === index ? " on" : ""}`} aria-current={i === index ? "step" : undefined} onClick={() => setIndex(i)}>
              <span className="num">{i + 1}</span>
              <span className="what">{actionText(x)}{x.modelReason && <span className="sm muted">AI 自述，不是證據：{x.modelReason}</span>}</span>
              <span className="r sm muted">{actionResult(x)}</span>
            </button>
          </li>
        ))}
      </ol>
    </>
  );
}
