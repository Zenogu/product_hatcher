// 執行畫面共用的進度元件。所有狀態都直接取自後端，不由畫面推算。
import { useEffect, useState, type ReactNode } from "react";
import type { RunView } from "../../shared/generated/api.schema.d.ts";
import type { ActionEvent } from "../../shared/generated/run-event.schema.d.ts";
import type { TaskAttempt } from "../../shared/generated/task-attempt.schema.d.ts";
import { Icon } from "./icon.tsx";
import { actionResult, actionText, elapsedText } from "./run-text.ts";
import { StatusTag, Tag } from "./tag.tsx";
import "./run.css";

export const attemptsOf = (view: RunView) => [...(view.attempts as unknown as TaskAttempt[])].sort((a, b) => a.order - b.order);
const statusOf = (a: TaskAttempt) => (a.scheduleStatus === "finished" ? a.outcome! : a.scheduleStatus);

/** 每秒更新；不放在會朗讀的區域。 */
export function Elapsed({ since }: { since: string | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  return <>{since ? elapsedText(now - Date.parse(since)) : "準備中"}</>;
}

const SEGMENT = { finished: "done", running: "now", interrupted: "cut", pending: undefined, not_run: undefined } satisfies Record<TaskAttempt["scheduleStatus"], string | undefined>;
/** 同樣的資訊已經寫在文字與表格裡，這一條只是輔助。 */
export const Segments = ({ view }: { view: RunView }) => (
  <div className="segments" aria-hidden="true">{attemptsOf(view).map((a) => <i key={a.attemptId} className={SEGMENT[a.scheduleStatus]} />)}</div>
);

/** 進度那張卡的上半部。 */
export const RunBanner = ({ small, big, spinning, action }: { small: string; big: ReactNode; spinning: boolean; action?: ReactNode }) => (
  <div className="run-banner">
    <span className={spinning ? "spinner" : "spinner still"}><Icon name={spinning ? "spinner" : "warning"} /></span>
    <div><p className="footnote">{small}</p><p className="run-big">{big}</p></div>
    {action && <div className="row">{action}</div>}
  </div>
);

export function RunMatrix({ view }: { view: RunView }) {
  const { personaSet: { personas }, taskSpecification: { tasks } } = view.run.snapshot, attempts = attemptsOf(view);
  return (
    <table className="history run-matrix">
      <caption className="sr-only">每位人設在每個任務的結果</caption>
      <thead><tr><th scope="col">人設</th>{tasks.map((task, i) => <th scope="col" key={task.taskId}>{i + 1}. {task.name}</th>)}</tr></thead>
      <tbody>
        {personas.map((persona) => (
          <tr key={persona.personaId}>
            <th scope="row">{persona.name}</th>
            {tasks.map((task) => {
              const attempt = attempts.find((a) => a.personaId === persona.personaId && a.taskId === task.taskId);
              return <td key={task.taskId}>{attempt && <><StatusTag status={statusOf(attempt)} />{attempt.reviewReasons.length > 0 && <Tag tone="draft">需人工複核</Tag>}</>}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const SHOWN = 5;
export const RecentActions = ({ actions }: { actions: readonly ActionEvent[] }) => (
  <table className="history">
    <thead><tr><th scope="col">次序</th><th scope="col">操作</th><th scope="col">結果</th></tr></thead>
    <tbody>
      {actions.slice(-SHOWN).reverse().map((action) => (
        <tr key={action.actionId}><td className="run-order">{action.phase === "preparation" ? `準備 ${action.sequence}` : action.sequence}</td><td>{actionText(action)}</td><td>{actionResult(action)}</td></tr>
      ))}
    </tbody>
  </table>
);

/** 圖片讀不到時說明，不放替代圖。換圖時要給不同的 key。 */
export function LatestScreen({ src, caption }: { src: string; caption: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <figure className="run-screen">
      {failed ? <p>畫面證據無法讀取。</p> : <div className="shot"><img src={src} alt={caption} width={1280} height={800} onError={() => setFailed(true)} /></div>}
      <figcaption className="footnote">{caption}</figcaption>
    </figure>
  );
}
