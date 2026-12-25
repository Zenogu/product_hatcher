// 測試任務說明書（確認點二）：線框 task-*、start-busy。
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Task, Tasks, TaskSpecView } from "../../shared/generated/api.schema.d.ts";
import type { TaskSpecification } from "../../shared/generated/task-specification.schema.d.ts";
import { ApiFailure, confirmTasks, getSettings, isUncertain, listCredentials, saveTasks } from "../api/client.ts";
import { dismissJob, startTasks } from "../api/jobs.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { useProject, type LoadedFacts, type ProjectState } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard } from "../components/decision.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { type GenerationProblem, generationProblem, useGenerationFailure } from "../components/generation.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { ConflictDecision, ConflictNotice, COST, NoKeyNotice, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Empty, Working } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { activeRun } from "../flow.ts";
import { formatTime } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { LoginConditionDialog } from "./conditions.tsx";
import { GenerationNextButton } from "./personas.tsx";
import { createRun, findActiveRun } from "./run-api.ts";
import { EditTask } from "./task-edit.tsx";
import { blankForm, formOf, moveTask, removeTask, RULES, type TaskForm } from "./task-form.ts";

const TITLE = "測試任務說明書", PEOPLE = 6, SUB = `${PEOPLE} 位人設都會依序做這些任務`;
const Simulated = () => <Tag tone="draft">AI 模擬</Tag>;

export function TasksPage({ projectId }: { projectId: string }) {
  const state = useProject(projectId), failure = useGenerationFailure("tasks", state), { facts, jobs } = state;
  if (!facts) return <ProjectPending page="tasks" state={state} />;
  const view = facts.tasks, problem = failure && generationProblem(failure, "任務");
  const generate = () => startTasks(projectId, view?.taskSpecification.version ?? null);
  const again = () => { dismissJob("tasks", projectId); state.reload(); };

  if (jobs.tasks?.state === "running") return (
    <ProjectFrame page="tasks" state={state}>
      <PageHead title={TITLE} tag={<Simulated />} sub={SUB} />
      <Card title="產生任務"><Working title={view ? "正在重新產生測試任務" : "人設已確認，正在產生測試任務"}>可能需要幾分鐘。可以離開這頁，完成後會保存在這裡。{view && `目前的第 ${view.taskSpecification.version} 版會保留到新版完成。`}</Working></Card>
    </ProjectFrame>
  );
  if (view) return <TaskSpecPage state={state} facts={facts} view={view} problem={problem} onGenerate={generate} onReload={again} />;

  const personas = pathTo({ page: "personas", projectId }), confirmed = facts.personas?.personaSet.status === "confirmed";
  return (
    <ProjectFrame page="tasks" state={state} status={problem ? "任務產生失敗" : undefined} aside={
      !confirmed ? undefined
      : problem ? <DecisionCard title={problem.next === "settings" ? "先處理 Claude 金鑰" : problem.next === "reload" ? "先重新讀取" : "處理後再試一次"} actions={<><LinkButton to={personas}>查看人設</LinkButton><GenerationNextButton problem={problem} onRetry={generate} onReload={again} /></>} />
      : <DecisionCard title="產生測試任務？" actions={<Button primary onClick={generate}>產生任務</Button>}>
          <ul><li>會依已確認的 {PEOPLE} 位人設產生 {RULES.tasks.min} 到 {RULES.tasks.max} 個任務。</li><li>任務會由 Claude 產生。{COST}</li><li>如果剛才已經開始產生，按下後會接續同一次，不會重複產生。</li></ul>
        </DecisionCard>}>
      <PageHead title={TITLE} tag={<Simulated />} sub={SUB} />
      {problem && <Notice tone={problem.tone} title={problem.title} live="alert"><p>{problem.message}</p></Notice>}
      <Card title="測試任務">
        {!confirmed ? <Empty title="先確認人設" action={<LinkButton to={personas}>前往受測人設</LinkButton>}>人設確認後，才能產生測試任務。</Empty>
          : problem ? <p>已確認的 {PEOPLE} 位人設都還在，不需要重新確認。</p> : <Empty title="還沒有測試任務">按右側的「產生任務」開始。</Empty>}
      </Card>
    </ProjectFrame>
  );
}

// ---- 已經有任務 ----

type ReviewItem = TaskSpecification["reviewItems"][number];
type Open = { kind: "edit"; task: Task } | { kind: "add"; form: TaskForm } | { kind: "delete"; task: Task } | { kind: "regenerate" } | { kind: "reedit" } | { kind: "login" } | null;
type SpecPageProps = { state: ProjectState; facts: LoadedFacts; view: TaskSpecView; problem: GenerationProblem | null; onGenerate: () => void; onReload: () => void };

function TaskSpecPage({ state, facts, view, problem, onGenerate, onReload }: SpecPageProps) {
  const { projectId } = state, { taskSpecification: spec, contentSha256 } = view, { tasks, version, status, reviewItems } = spec;
  const [open, setOpen] = useState<Open>(null), [conflict, setConflict] = useState<"確認" | "修改" | "開始測試" | null>(null), [blocked, setBlocked] = useState<string | null>(null), [message, setMessage] = useState("");
  const accounts = useApi("credentials", listCredentials), settings = useApi("settings", getSettings).data, { busy, error, run, clear } = useAction();
  const moved = useRef<{ taskId: string; step: -1 | 1 } | null>(null);
  const linked = facts.project.accessConditions.flatMap((c) => c.credentialRef ?? []), usable = (accounts.data?.items ?? []).filter((a) => linked.includes(a.credentialRef));
  const personasConfirmed = facts.personas?.personaSet.status === "confirmed", confirmed = status === "confirmed", review = status === "needs_review";
  const editable = status === "draft" && !conflict, full = tasks.length >= RULES.tasks.max;
  const own = activeRun(facts.runs), other = useApi(confirmed && !own ? "active-run" : "none", (signal) => (confirmed && !own ? findActiveRun(signal) : Promise.resolve(null)));
  const active = own ? { projectId, runId: own.runId, projectName: null } : other.data, missing = tasks.filter((t) => reviewItems.some((x) => x.kind === "missing_credential" && x.taskId === t.taskId));
  const numberOf = (task: Task) => tasks.indexOf(task) + 1, close = () => setOpen(null);

  const save = (next: Tasks, resolvedReviewItemIds: string[] = []) => saveTasks(projectId, contentSha256, { baseVersion: version, tasks: next, resolvedReviewItemIds });
  const saved = (next: TaskSpecView) => { close(); setBlocked(null); dismissJob("tasks", projectId); state.apply({ tasks: next }); };
  const loadLatest = () => { close(); setConflict(null); setBlocked(null); clear(); state.reload(); };
  /** 頁面上直接送出的動作；版本過期時改成請使用者載入最新內容。 */
  const act = (what: "確認" | "修改", action: () => Promise<TaskSpecView>, done = "") => run(async () => {
    setBlocked(null); setMessage("");
    try { saved(await action()); setMessage(done); } catch (caught) {
      if (caught instanceof ApiFailure && ["version_conflict", "task_spec_needs_review"].includes(caught.code)) { close(); return setConflict(what); }
      throw caught;
    }
  });

  const recheck = () => { loadLatest(); other.reload(); };
  const start = () => run(async () => {
    setMessage("");
    try {
      const { run: { runId } } = await createRun({ projectId, target: { kind: "project_url" }, personaSetVersion: spec.personaSetVersion, taskSpecVersion: version, limits: null, baseRunId: null });
      navigate(pathTo({ page: "run", projectId, runId }));
    } catch (caught) {
      if (!(caught instanceof ApiFailure)) throw caught;
      if (["version_conflict", "task_spec_needs_review", "task_spec_not_confirmed", "persona_set_not_confirmed"].includes(caught.code)) return setConflict("開始測試");
      // 剛好有另一輪先開始：找到是哪一輪就帶使用者過去，找不到才顯示原因。
      const running = caught.code === "run_already_active" ? await findActiveRun().catch(() => null) : null;
      if (!running) throw caught;
      other.setData(running);
      state.reload();
    }
  });

  function move(task: Task, step: -1 | 1) {
    const result = moveTask(tasks, tasks.indexOf(task), step);
    if ("reason" in result) { setMessage(""); return setBlocked(result.reason); }
    moved.current = { taskId: task.taskId, step };
    void act("修改", () => save(result.tasks), `「${task.name}」已移到第 ${numberOf(task) + step} 個。`);
  }
  // 移到最前或最後時，剛才按的按鈕會停用；焦點改到同一個任務的另一個方向。
  useEffect(() => {
    const last = moved.current;
    if (!last || busy) return;
    moved.current = null;
    const buttons = document.querySelectorAll<HTMLButtonElement>(`[data-move="${last.taskId}"]`);
    [...buttons].sort((a) => (a.dataset.step === String(last.step) ? -1 : 1)).find((b) => !b.disabled)?.focus();
  }, [tasks, busy]);

  const regenerate = <Button busy={busy} blocked={personasConfirmed ? null : true} onClick={() => setOpen({ kind: "regenerate" })}>{review ? "重新產生任務" : "重新產生"}</Button>;
  const aside = conflict ? <ConflictDecision onLoad={loadLatest} />
    : review ? personasConfirmed
      ? <DecisionCard title="任務要怎麼處理？" actions={<>{regenerate}<Button primary busy={busy} onClick={() => void act("修改", () => save(tasks), "已建立新草稿，請檢視後確認。")}>沿用這些任務</Button></>}><p>兩種做法都會產生新草稿，需要你再確認一次。重新產生會使用 Claude。</p></DecisionCard>
      : <DecisionCard title="先確認人設" actions={<LinkButton primary to={pathTo({ page: "personas", projectId })}>前往受測人設</LinkButton>}><p>專案或人設改過了。人設確認後，才能沿用或重新產生任務。</p></DecisionCard>
    : confirmed ? active
      ? <DecisionCard title="先處理執行中的測試" actions={<><Button onClick={recheck}>重新檢查</Button><LinkButton primary to={pathTo({ page: "run", projectId: active.projectId, runId: active.runId })}>查看執行中的測試</LinkButton></>} />
      : <StartCard count={tasks.length} busy={busy} noKey={settings?.apiKeyConfigured === false} onStart={() => void start()} onEdit={() => setOpen({ kind: "reedit" })} />
    : missing.length > 0 ? (
      <DecisionCard label="等你填寫" title="先補上測試帳號" actions={<><Button onClick={() => setOpen({ kind: "edit", task: missing[0]! })}>編輯任務 {numberOf(missing[0]!)}</Button><Button primary blocked>確認說明書</Button></>}>
        <ul>
          <li>任務 {missing.map(numberOf).join("、")} 需要登入，但還沒有選帳號。</li><li>其他修改都已保存在草稿，可以稍後再回來。</li>
          {usable.length === 0 && <li>新增帳號會改變專案設定，人設需要再確認一次；內容會保留。</li>}
        </ul>
      </DecisionCard>
    ) : <ConfirmCard tasks={tasks} reviewItems={reviewItems} regenerate={regenerate} busy={busy} onConfirm={() => void act("確認", () => confirmTasks(projectId, { version, contentSha256 }))} />;

  const personaVersion = facts.personas?.personaSet.version ?? 0;
  const tag = confirmed ? <Tag tone="ok" icon="check">已確認</Tag> : review ? <Tag tone="warn" icon="warning">需重新確認</Tag> : conflict ? <Tag tone="warn">不是最新內容</Tag> : <Tag tone="draft">草稿・第 {version} 版</Tag>;
  const sub = confirmed && spec.confirmation ? `第 ${version} 版・確認於 ${formatTime(spec.confirmation.confirmedAt)}・依第 ${spec.personaSetVersion} 版人設`
    : editable ? `依第 ${spec.personaSetVersion} 版人設產生・共 ${tasks.length} 個任務，可調整為 ${RULES.tasks.min} 到 ${RULES.tasks.max} 個` : SUB;

  return (
    <ProjectFrame page="tasks" state={state} status={conflict ? "內容需要更新" : confirmed ? active ? "等待另一輪結束" : undefined : missing.length > 0 && editable ? "等你補上測試帳號" : undefined} aside={aside}>
      <PageHead title={TITLE} tag={tag} sub={sub} actions={editable && <Button icon="plus" busy={busy} blocked={full && `最多 ${RULES.tasks.max} 個任務`} onClick={() => setOpen({ kind: "add", form: blankForm(facts.project.url, tasks[0]) })}>新增任務</Button>} />
      {conflict && <ConflictNotice subject="任務" action={conflict} />}
      {problem && !conflict && (
        <Notice tone={problem.tone} title={problem.title} live="alert">
          <p>{problem.message}目前的第 {version} 版沒有改變。</p>
          {problem.next === "settings" && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}
          {problem.next === "reload" && <Button small onClick={onReload}>重新讀取</Button>}
        </Notice>
      )}
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已完成" : "這次沒有完成"} live="alert">
        <p>{error.message}</p>{error.details.map((d, i) => { const at = /^\/tasks\/(\d+)/.exec(d.path)?.[1]; return <p key={i}>{at && `任務 ${Number(at) + 1}：`}{d.message}</p>; })}
        {isUncertain(error) && <Button small onClick={loadLatest}>重新讀取</Button>}
      </Notice>}
      {blocked && <Notice tone="warn" title="這樣排會影響其他任務，沒有移動" live="alert"><p>{blocked}</p></Notice>}
      {review && <Notice tone="warn" title={personaVersion !== spec.personaSetVersion ? `人設已改成第 ${personaVersion} 版` : "專案資料改過了"}><p>這份任務是依第 {spec.personaSetVersion} 版人設寫的，現在不能用來測試。請檢查任務是否仍然適合。</p></Notice>}
      {confirmed && active && <Notice tone="warn" title="另一輪測試還在執行" live="alert"><p>{active.projectName && `正在測試的專案：${active.projectName}。`}一次只能跑一輪。等它結束或先停止，再開始這一輪。</p></Notice>}
      {confirmed && settings?.apiKeyConfigured === false && <NoKeyNotice>開始測試需要金鑰。已確認的內容不受影響。</NoKeyNotice>}
      <p className="message" role="status">{message}</p>
      {confirmed && !active && (
        <Card title="這一輪的設定">
          <dl className="facts">
            <div><dt>執行順序</dt><dd>{PEOPLE} 位人設依序進行，每位做完 {tasks.length} 個任務才換下一位</dd></div>
            <div><dt>瀏覽器</dt><dd>固定桌面視窗 1280 × 800</dd></div>
            <div><dt>執行中</dt><dd>已確認的設定會鎖定，不會在途中改變</dd></div>
          </dl>
        </Card>
      )}
      {tasks.map((task, i) => (
        <Card key={task.taskId} title={task.name} number={i + 1} actions={editable
          ? <>
              <Button small busy={busy} blocked={i === 0} data-move={task.taskId} data-step={-1} aria-label={`上移 ${task.name}`} onClick={() => move(task, -1)}>上移</Button>
              <Button small busy={busy} blocked={i === tasks.length - 1} data-move={task.taskId} data-step={1} aria-label={`下移 ${task.name}`} onClick={() => move(task, 1)}>下移</Button>
              <Button small icon="edit" busy={busy} aria-label={`編輯 ${task.name}`} onClick={() => setOpen({ kind: "edit", task })}>編輯</Button>
            </>
          : <Tag tone="outline">{PEOPLE} 位都會做</Tag>}>
          {reviewItems.filter((item) => item.taskId === task.taskId).map((item) => (
            <Reminder key={item.reviewItemId} item={item} {...(editable && {
              busy, hasAccount: usable.length > 0, onEdit: () => setOpen({ kind: "edit", task }), onAddAccount: () => setOpen({ kind: "login" }),
              onNoLogin: () => void act("修改", () => save(tasks.map((t) => (t === task ? { ...t, startConditions: { ...t.startConditions, login: "not_required", credentialRef: null } } : t)) as unknown as Tasks), `任務 ${i + 1} 已改成不需登入。`),
              onResolve: () => void act("修改", () => save(tasks, [item.reviewItemId]), "已移除這項提醒。"),
            } satisfies ReminderActions)} projectId={projectId} />
          ))}
          <TaskFacts task={task} tasks={tasks} accountName={accounts.data?.items.find((a) => a.credentialRef === task.startConditions.credentialRef)?.label} />
        </Card>
      ))}
      {(open?.kind === "edit" || open?.kind === "add") && (
        <EditTask tasks={tasks} before={open.kind === "edit" ? open.task : null} initial={open.kind === "edit" ? formOf(open.task) : open.form} accounts={usable} onSave={save}
          onSaved={(next) => { saved(next); setMessage(open.kind === "edit" ? "任務已儲存。" : "已新增任務。"); }} onDelete={() => { if (open.kind === "edit") setOpen({ kind: "delete", task: open.task }); }}
          onClose={(stale) => { close(); if (stale) setConflict("修改"); }} onLoadLatest={loadLatest} />
      )}
      {open?.kind === "delete" && <DeleteTask task={open.task} tasks={tasks} busy={busy} error={error} onClose={close} onDelete={(next) => void act("修改", () => save(next), `已刪除「${open.task.name}」。`)} />}
      {open?.kind === "login" && <LoginConditionDialog facts={facts} onClose={close} onStale={state.reload} onSaved={(project) => { close(); accounts.reload(); state.apply({ project }); }} />}
      {open?.kind === "reedit" && (
        <ConfirmDialog title="要修改已確認的任務嗎？" confirm="建立新草稿" busy={busy} onClose={close} onConfirm={() => void act("修改", () => save(tasks), "已建立新草稿。")}>
          {error && <Notice tone="bad" title="沒有建立新草稿" live="alert"><p>{error.message}</p></Notice>}
          <p>會建立新的草稿，需要重新確認才能開始測試。跑過的報告不受影響。</p>
        </ConfirmDialog>
      )}
      {open?.kind === "regenerate" && (
        <ConfirmDialog title="要重新產生任務嗎？" confirm="重新產生" cancel="保留目前的任務" onClose={close} onConfirm={() => { close(); onGenerate(); }}>
          <p>會建立第 {version + 1} 版草稿，取代目前的 {tasks.length} 個任務。<b>你在第 {version} 版做的修改不會帶過去，也不能在畫面上還原。</b></p>
          <p>產生失敗時，目前的任務會保留。</p>
          <p>會再次使用 Claude。{COST}</p>
        </ConfirmDialog>
      )}
    </ProjectFrame>
  );
}

const StartCard = ({ count, busy, noKey, onStart, onEdit }: { count: number; busy: boolean; noKey: boolean; onStart: () => void; onEdit: () => void }) => (
  <DecisionCard title="開始測試？" actions={<><Button busy={busy} onClick={onEdit}>修改任務</Button><Button primary busy={busy} blocked={noKey} onClick={onStart}>開始測試</Button></>}>
    <ul>
      <li>會送到 Claude API：專案簡介、人設、任務、測試畫面截圖與畫面上的文字。</li><li>{COST}</li>
      <li>共 {PEOPLE * count} 次，一次只跑一項，可隨時停止。</li>
    </ul>
    {noKey && <p><b>先設定金鑰，才能開始測試。</b></p>}
  </DecisionCard>
);

function ConfirmCard({ tasks, reviewItems, regenerate, busy, onConfirm }: { tasks: readonly Task[]; reviewItems: readonly ReviewItem[]; regenerate: ReactNode; busy: boolean; onConfirm: () => void }) {
  const limits = tasks.map((t) => t.maxActions), low = Math.min(...limits), high = Math.max(...limits);
  const reminders = tasks.flatMap((t, i) => { const n = reviewItems.filter((x) => x.taskId === t.taskId).length; return n ? [`任務 ${i + 1} 有 ${n} 項`] : []; });
  return (
    <DecisionCard title="確認這份任務說明書？" actions={<>{regenerate}<Button primary busy={busy} onClick={onConfirm}>確認說明書</Button></>}>
      <ul>
        <li>{PEOPLE} 位人設都會做這 {tasks.length} 個任務，共 {PEOPLE * tasks.length} 次。</li>
        <li>每位、每個任務最多操作 {low === high ? low : `${low} 到 ${high}`} 次。</li>
        {reminders.length > 0 && <li>{reminders.join("，")}提醒；確認代表你已看過。</li>}
        <li>確認後還要按「開始測試」才會執行。</li>
      </ul>
    </DecisionCard>
  );
}

type ReminderActions = { busy: boolean; hasAccount: boolean; onEdit: () => void; onAddAccount: () => void; onNoLogin: () => void; onResolve: () => void };
const REMINDER = { missing_condition: "可能缺少條件", missing_credential: "還沒有選測試帳號", leak_risk: "目標可能透露答案", strategy_limit_conflict: "有人設的做事方式來不及生效" } satisfies Record<ReviewItem["kind"], string>;

/** 沒有給動作時只顯示內容，用在已確認或需要重新確認的任務。 */
function Reminder({ item, projectId, busy, hasAccount, onEdit, onAddAccount, onNoLogin, onResolve }: { item: ReviewItem; projectId: string } & Partial<ReminderActions>) {
  return (
    <Notice tone={item.kind === "missing_credential" ? "bad" : "warn"} title={REMINDER[item.kind]}>
      <p>{item.message}</p>
      {item.kind === "missing_credential" && <p>草稿已儲存，但選好帳號前不能確認，也不能開始測試。</p>}
      {onEdit && (
        <div className="row">
          {item.kind === "missing_credential" && <>{hasAccount ? <Button small onClick={onEdit}>選擇測試帳號</Button> : <Button small onClick={onAddAccount}>新增測試帳號</Button>}<Button small busy={busy ?? false} onClick={onNoLogin}>改成不需登入</Button></>}
          {item.kind === "leak_risk" && <Button small onClick={onEdit}>修改目標</Button>}
          {item.kind === "strategy_limit_conflict" && <Button small onClick={onEdit}>調整次數</Button>}
          {item.kind === "missing_condition" && <><LinkButton small to={pathTo({ page: "site", projectId })}>補上存取條件</LinkButton><Button small onClick={onEdit}>編輯任務</Button></>}
          {item.source === "model" && <Button small busy={busy ?? false} onClick={onResolve}>已處理，移除提醒</Button>}
        </div>
      )}
    </Notice>
  );
}

const SESSION = { fresh: "全新的瀏覽器", continue: "接續前一個任務的瀏覽器" }, LOGIN = { not_required: "不需登入", logged_in: "要先登入", logged_out: "要先登出" };
const List = ({ items, empty }: { items: readonly string[]; empty: string }) => (items.length > 1 ? <ul className="bullets">{items.map((x, i) => <li key={i}>{x}</li>)}</ul> : <>{items[0] ?? empty}</>);

function criterionText({ check, expected, description }: Task["successCriteria"][number]): string {
  if (check === "semantic") return `${description}（由 AI 看畫面判斷）`;
  return `${description}（${check === "visible_text" ? "畫面出現" : "網址包含"}「${expected}」）`;
}

function TaskFacts({ task, tasks, accountName }: { task: Task; tasks: readonly Task[]; accountName: string | undefined }) {
  const { startUrl, session, login, credentialRef, requiredData, prerequisiteTaskIds } = task.startConditions;
  const account = login !== "logged_in" ? "" : credentialRef ? accountName ? `（${accountName}）` : "（帳號無法使用）" : "（尚未選帳號）";
  const before = prerequisiteTaskIds.map((id) => { const i = tasks.findIndex((t) => t.taskId === id); return `任務 ${i + 1}「${tasks[i]?.name ?? ""}」`; });
  return (
    <dl className="facts">
      <div><dt>任務目標</dt><dd className="pre">{task.goal}</dd></div>
      <div><dt>起始條件</dt><dd>從 {startUrl} 開始・{SESSION[session]}・{LOGIN[login]}{account}</dd></div>
      {before.length > 0 && <div><dt>要先完成</dt><dd>{before.join("、")}</dd></div>}
      <div><dt>需要的資料</dt><dd><List items={requiredData} empty="不需特定資料" /></dd></div>
      <div><dt>給 AI 用的資料</dt><dd><List items={task.availableData} empty="無" /></dd></div>
      <div><dt>成功條件</dt><dd><List items={task.successCriteria.map(criterionText)} empty="無" /></dd></div>
      <div><dt>操作上限</dt><dd>每位人設最多 {task.maxActions} 次</dd></div>
      <div><dt>提前停止</dt><dd>同一動作連續 {task.noProgressLimit} 次沒有進展</dd></div>
      <div><dt>操作範圍</dt><dd>只在 {task.allowedScope.origins.map((o) => new URL(o).host).join("、")} 內操作<p className="footnote">{task.allowedScope.description}</p></dd></div>
      <div><dt>停止邊界</dt><dd><List items={task.stopBoundaries.map((b) => `${b.description}（遇到${b.blockedLabels.map((x) => `「${x}」`).join("、")}就停）`)} empty="無" /></dd></div>
      <div><dt>缺少條件時</dt><dd>{task.missingConditionHandling}</dd></div>
    </dl>
  );
}

function DeleteTask({ task, tasks, busy, error, onClose, onDelete }: { task: Task; tasks: readonly Task[]; busy: boolean; error: ApiFailure | null; onClose: () => void; onDelete: (tasks: Tasks) => void }) {
  const result = removeTask(tasks, task.taskId);
  return (
    <ConfirmDialog title={`要刪除「${task.name}」嗎？`} confirm="刪除任務" busy={busy} onClose={onClose} onConfirm={() => onDelete(result.tasks)}>
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已刪除" : "任務沒有刪除"} live="alert"><p>{error.message}</p></Notice>}
      <p>刪除後無法還原，要的話得重新新增。</p>
      {result.notes.length > 0 && <Notice tone="warn" title="會影響其他任務">{result.notes.map((text) => <p key={text}>{text}</p>)}</Notice>}
    </ConfirmDialog>
  );
}
