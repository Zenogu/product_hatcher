// 修改介面：提供原始碼、修改計畫（確認點三）、再次修改。線框 source-*、plan-*、revise-again。
import { useEffect, useState, type ReactNode } from "react";
import type { PlanView } from "../../shared/generated/api.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { ApiFailure, getSettings, isUncertain } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { useProject } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard } from "../components/decision.tsx";
import { Choice, Select, TextArea, TextField } from "../components/field.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { ConflictDecision, ConflictNotice, COST, NoKeyNotice, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Empty, Failed, Working } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { formatTime, textError } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { confirmPlan, createRevision, getPlan, getReport, getRevision, getSource, savePlan } from "./change-api.ts";
import { ChangeHistoryCard, changePath, IssueLinks, NotPlanned, Pending, type Place, reportPath } from "./change-parts.tsx";
import { issueNumbers, planProblem, RELATION, UNSUPPORTED } from "./change-text.ts";
import { clearPlanJob, type PlanJob, type Relation, startPlan, usePlanJob } from "./plan-jobs.ts";
import { RevisionPages } from "./revision.tsx";
import "./change.css";

const TITLE = "修改介面", SUB = "只支援可直接編輯的 HTML、CSS、JavaScript；不會改動你的原始檔", TEXT_MAX = 4000, PATH_MAX = 1024;
export type Ready = Place & { report: RunExport };

export function ChangePage({ projectId, runId, part = "" }: { projectId: string; runId?: string; part?: string }) {
  const state = useProject(projectId);
  if (!state.facts) return <ProjectPending page="change" state={state} />;
  const latest = state.facts.runs.filter((r) => (r.issueCount ?? 0) > 0).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0], id = runId ?? latest?.runId;
  if (!id) return (
    <ProjectFrame page="change" state={state}>
      <PageHead title={TITLE} sub={SUB} />
      <Card title="修改計畫"><Empty title="還沒有可以修改的問題" action={<LinkButton to={pathTo({ page: "overview", projectId })}>回專案總覽</LinkButton>}>測試報告分析完成並找到問題後，才能提出修改計畫。</Empty></Card>
    </ProjectFrame>
  );
  return <WithReport key={id} place={{ state, projectId, runId: id }} part={part} />;
}

function WithReport({ place, part }: { place: Place; part: string }) {
  const { data, error, reload } = useApi(`report:${place.runId}`, (signal) => getReport(place.runId, signal));
  if (!data && error?.code === "run_not_finished") return (
    <ProjectFrame page="change" state={place.state}><PageHead title={TITLE} /><Card title="修改計畫"><Empty title="這一輪還沒結束" action={<LinkButton to={pathTo({ page: "run", projectId: place.projectId, runId: place.runId })}>看進度</LinkButton>}>測試結束並完成分析後，才能提出修改計畫。</Empty></Card></ProjectFrame>
  );
  if (!data || data.run.projectId !== place.projectId) return <Pending place={place} title={TITLE} error={error} missing={Boolean(data)} onRetry={reload} />;
  const ready = { ...place, report: data }, [id = "", sub = ""] = part.split("/");
  if (id.startsWith("rev_")) return <RevisionPages key={id} place={ready} revisionId={id} sub={sub} />;
  if (id) return <PlanPage key={id} place={ready} planId={id} />;
  return <Start place={ready} />;
}

/** 這一輪的起點：沒有可改的問題、正在產生、或填寫來源。 */
function Start({ place }: { place: Ready }) {
  const { report: { analysis, run }, state } = place, { target } = run.snapshot;
  if (analysis.status !== "completed" || analysis.issues.length === 0) return (
    <ProjectFrame page="change" state={state} aside={<DecisionCard title="改看報告" actions={<LinkButton primary to={reportPath(place)}>回報告</LinkButton>}><p>報告與建議仍可查看和匯出。</p></DecisionCard>}>
      <PageHead title={TITLE} sub={SUB} />
      <Card title="修改計畫">
        {analysis.status === "completed" ? <Empty title="沒有可以修改的問題">這份報告沒有找到有證據支持的問題，所以無法產生修改計畫。</Empty>
          : <Empty title="這份報告還沒有分析結果">修改計畫要依據報告裡的問題。請先回報告完成分析。</Empty>}
      </Card>
      <ChangeHistoryCard projectId={place.projectId} runId={place.runId} title="先前的計畫與修改版" />
    </ProjectFrame>
  );
  return (
    <PlanJobGate place={place}>
      {(job) => target.kind === "revision"
        ? <AgainForm place={place} job={job} revision={{ id: target.revisionId, number: target.revisionNumber }} sourceId={null} needsReason={false} back={reportPath(place)} />
        : <SourceForm place={place} job={job} />}
    </PlanJobGate>
  );
}

/** 產生計畫期間顯示進度；完成後打開草稿，由使用者確認。 */
export function PlanJobGate({ place, children }: { place: Ready; children: (job: PlanJob | null) => ReactNode }) {
  const job = usePlanJob(place.runId), planId = job?.state === "done" ? job.planId : null;
  useEffect(() => { if (planId) { clearPlanJob(place.runId); navigate(changePath(place, planId), { replace: true }); } }, [planId]);
  if (job?.state !== "running" && !planId) return children(job);
  return (
    <ProjectFrame page="change" state={place.state} status="正在提出修改計畫">
      <PageHead title="修改計畫" sub="依報告問題與你提供的原始碼" />
      <Card title="產生計畫"><Working title="正在提出修改計畫">可能需要幾分鐘。可以離開這頁，完成後會保存。目前沒有修改任何檔案。</Working></Card>
    </ProjectFrame>
  );
}

/** 產生計畫沒有成功的原因。需要選入口頁面時由表單說明。 */
function PlanFailure({ error, onReload }: { error: ApiFailure; onReload: () => void }) {
  const problem = planProblem(error);
  return (
    <Notice tone={problem.tone} title={problem.title} live="alert">
      <p>{problem.message}</p>
      {problem.settings && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}
      {isUncertain(error) && <Button small onClick={onReload}>重新讀取</Button>}
    </Notice>
  );
}
const useKeyMissing = () => useApi("settings", getSettings).data?.apiKeyConfigured === false;

// ---- 提供原始碼 ----

function SourceForm({ place, job }: { place: Ready; job: PlanJob | null }) {
  const old = job?.input.kind === "source" ? job.input : null, error = job?.state === "failed" ? job.error : null, noKey = useKeyMissing();
  const [path, setPath] = useState(old?.path ?? ""), [entry, setEntry] = useState(old?.entryHtml ?? ""), [relation, setRelation] = useState<Relation | null>(old?.relation ?? null), [note, setNote] = useState(old?.note ?? ""), [round, setRound] = useState(0);
  const same = path.trim() === old?.path, candidates = same && error?.code === "entry_html_required" ? error.entryCandidates ?? [] : [], unsupported = same && job?.state === "unsupported" ? job.reasons : null;
  const wrong = same && error?.code === "validation_failed" ? error.details : [], pathError = wrong.filter((d) => d.path === "/path").map((d) => d.message).join(" ") || null;
  const missing = !path.trim() ? "請先填寫原始碼位置" : candidates.length && !entry ? "請先選入口頁面" : !relation ? "請先選是不是同一版" : textError(note, TEXT_MAX, "請寫補充說明");
  const go = () => { if (!missing) startPlan(place.runId, { kind: "source", path: path.trim(), entryHtml: entry || null, relation: relation!, note: note.trim() }); };
  const changePathText = (value: string) => { setPath(value); setEntry(""); };

  const aside = unsupported
    ? <DecisionCard title="改用報告建議" actions={<><Button onClick={() => { clearPlanJob(place.runId); setPath(""); }}>換一份</Button><LinkButton primary to={reportPath(place, "export")}>匯出報告</LinkButton></>}><p>可以匯出報告交給開發人員，或換一份靜態原始碼。</p></DecisionCard>
    : <DecisionCard label={missing ? candidates.length && !entry ? "等你選擇" : "等你填寫" : "等你決定"} title={candidates.length && !entry ? "先選入口頁面" : "讀取原始碼並產生計畫？"}
        actions={<><LinkButton to={reportPath(place)}>回報告</LinkButton><Button primary blocked={Boolean(missing) || noKey} onClick={go}>產生修改計畫</Button></>}>
        <ul><li>相關原始碼會送到 Claude API。{COST}</li><li>這一步只提出計畫，不會修改檔案。</li></ul>
        {missing && <p className="footnote">{missing}</p>}
      </DecisionCard>;

  return (
    <ProjectFrame page="change" state={place.state} aside={aside}>
      <PageHead title="提供網站原始碼" sub={SUB} />
      {unsupported && <Notice tone="bad" title="這份原始碼無法自動修改" live="alert"><p>{unsupported.map((r) => UNSUPPORTED[r]).join("")}第一版只能修改可直接編輯的靜態檔案；報告與建議仍可使用。</p></Notice>}
      {error && error.code !== "entry_html_required" && !pathError && <PlanFailure error={error} onReload={() => { clearPlanJob(place.runId); setRound(round + 1); }} />}
      {noKey && <NoKeyNotice>產生修改計畫需要金鑰。填寫的內容離開這頁後不會保留。</NoKeyNotice>}
      <Card title="原始碼在哪裡" number={1}>
        <div className="stack">
          <TextField label="位置" hint="資料夾或單一 HTML 檔的完整路徑" value={path} maxLength={PATH_MAX} autoComplete="off" spellCheck={false} error={pathError} onChange={(e) => changePathText(e.target.value)} />
          {candidates.length > 0 && (
            <Select label="入口頁面" hint="找到多個可能的首頁，請選一個" value={entry} error={entry ? null : "選好入口頁面才能繼續。"} onChange={(e) => setEntry(e.target.value)}>
              <option value="">請選擇</option>{candidates.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          )}
          <p className="footnote">只會讀取，不會寫入。最多 2,000 個檔案、共 100 MB。</p>
        </div>
      </Card>
      <Card title="和受測網站是同一版嗎" number={2}>
        <div className="stack">
          <Choice legend="和剛才測試的版本比較" value={relation} onChange={setRelation} options={[
            { value: "same_version", label: "同一版", description: "就是剛才測試的版本" }, { value: "different_version", label: "不同版", description: "有些內容不一樣" }, { value: "unknown", label: "不確定", description: "計畫會提醒你核對" }]} />
          <TextArea label="補充說明" hint="必填，例如檔案從哪裡來、和網站差在哪裡" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </Card>
      <ChangeHistoryCard key={round} projectId={place.projectId} runId={place.runId} title="先前的計畫與修改版" />
    </ProjectFrame>
  );
}

// ---- 再次修改 ----

type AgainProps = { place: Ready; job: PlanJob | null; revision: { id: string; number: number }; /** 可以從原始檔重新開始時才給 */ sourceId: string | null; /** 沒有新的測試報告，要寫明想調整什麼 */ needsReason: boolean; back: string };
export function AgainForm({ place, job, revision, sourceId, needsReason, back }: AgainProps) {
  const old = job?.input.kind === "again" ? job.input : null, error = job?.state === "failed" ? job.error : null, noKey = useKeyMissing(), name = `修改版第 ${revision.number} 版`;
  const [base, setBase] = useState<"revision" | "source">(old?.base.kind ?? "revision"), [text, setText] = useState(old?.adjustment ?? ""), [round, setRound] = useState(0);
  const required = base === "revision" && needsReason, missing = text.trim() || required ? textError(text, TEXT_MAX, "請先寫想調整什麼") : null;
  const go = () => { if (!missing) startPlan(place.runId, { kind: "again", base: base === "source" && sourceId ? { kind: "source", sourceId } : { kind: "revision", revisionId: revision.id }, adjustment: text.trim() || null }); };
  return (
    <ProjectFrame page="change" state={place.state} aside={
      <DecisionCard label={missing ? "等你填寫" : "等你決定"} title="產生新的修改計畫？" actions={<><LinkButton to={back}>取消</LinkButton><Button primary blocked={Boolean(missing) || noKey} onClick={go}>產生修改計畫</Button></>}>
        <ul><li>會使用 Claude。{COST}</li><li>這一步只提出計畫，不會修改檔案。</li><li>計畫要再由你確認一次。</li></ul>
        {missing && <p className="footnote">{missing}</p>}
      </DecisionCard>}>
      <PageHead title="再次修改" sub="先產生新的計畫，確認後才會動到檔案" />
      {error && <PlanFailure error={error} onReload={() => { clearPlanJob(place.runId); setRound(round + 1); }} />}
      {noKey && <NoKeyNotice>產生修改計畫需要金鑰。填寫的內容離開這頁後不會保留。</NoKeyNotice>}
      <Card title="從哪一版開始改">
        {sourceId ? <Choice legend="基礎版本" value={base} onChange={setBase} options={[{ value: "revision", label: name, description: "保留已經改好的內容，再往下調整" }, { value: "source", label: "從原始檔重新開始", description: `不帶入第 ${revision.number} 版的修改` }]} />
          : <p><b>{name}</b>：這份報告測的就是這一版，所以只能從它開始改。</p>}
      </Card>
      <Card title="想調整什麼">
        <div className="stack">
          <TextArea label="說明" hint={required ? "必填；還沒有新的測試報告，需要你說明哪裡不滿意" : "選填"} rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="footnote">只會處理報告中的問題；和問題無關的要求不會納入，計畫會說明。</p>
        </div>
      </Card>
      <Notice title="先前的檔案都會保留"><p>新的修改會放在另一份副本。你的原始檔和{name}都不會被改到。</p></Notice>
      <Card title="依據">
        <dl className="facts">
          <div><dt>報告</dt><dd>{formatTime(place.report.run.createdAt)}・{place.report.analysis.issues.length} 個問題</dd></div>
          <div><dt>會送到 Claude</dt><dd>問題清單、{base === "source" ? "原始檔" : name}的相關原始碼{base === "revision" && "、已改過的項目"}{text.trim() && "、你寫的說明"}</dd></div>
        </dl>
      </Card>
      <ChangeHistoryCard key={round} projectId={place.projectId} runId={place.runId} title="先前的計畫與修改版" />
    </ProjectFrame>
  );
}

// ---- 修改計畫 ----

const files = (items: PlanView["changePlan"]["items"]) => [...new Set(items.flatMap((i) => i.files))];

function PlanPage({ place, planId }: { place: Ready; planId: string }) {
  const { data: view, error, reload, setData } = useApi(`plan:${planId}`, (signal) => getPlan(planId, signal));
  if (!view || view.changePlan.runId !== place.runId) return <Pending place={place} title="修改計畫" error={error} missing={Boolean(view)} onRetry={reload} />;
  // 內容改變（別處存檔、重新載入）就重設勾選。
  return <PlanDetail key={view.contentSha256} place={place} view={view} loadError={error} reload={reload} onView={setData} />;
}

function PlanDetail({ place, view, loadError, reload, onView }: { place: Ready; view: PlanView; loadError: ApiFailure | null; reload: () => void; onView: (view: PlanView) => void }) {
  const { changePlan: plan } = view, { items, status, version, baseRevisionId } = plan, initial = items.filter((i) => i.included).map((i) => i.planItemId);
  const source = useApi(`source:${plan.sourceId}`, (signal) => getSource(plan.sourceId, signal)).data;
  const base = useApi(`base:${baseRevisionId}`, async (signal) => (baseRevisionId ? getRevision(baseRevisionId, signal) : null)).data;
  const [chosen, setChosen] = useState<readonly string[]>(initial), [conflict, setConflict] = useState(false), { busy, error, run } = useAction(), issues = issueNumbers(place.report.analysis.issues);
  const stale = status === "stale", selected = items.filter((i) => chosen.includes(i.planItemId)), dirty = selected.length !== initial.length || initial.some((id) => !chosen.includes(id));
  const restart = baseRevisionId && place.report.run.snapshot.target.kind !== "revision" ? changePath(place, `${baseRevisionId}/again`) : changePath(place);
  const toggle = (id: string) => setChosen(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);

  /** 這段只處理送出前就被擋下的情況；其他錯誤留在畫面上說明。 */
  const act = (action: () => Promise<void>) => run(async () => {
    try { await action(); } catch (caught) {
      if (caught instanceof ApiFailure && caught.code === "version_conflict") return setConflict(true);
      if (caught instanceof ApiFailure && ["plan_stale", "source_changed"].includes(caught.code)) reload();
      throw caught;
    }
  });
  const save = () => savePlan(plan.planId, view.contentSha256, version, selected.map((i) => i.planItemId));
  const confirm = () => act(async () => {
    let now = dirty ? await save() : view;
    try {
      if (now.changePlan.status !== "confirmed") now = await confirmPlan(plan.planId, { version: now.changePlan.version, contentSha256: now.contentSha256 });
      const revision = await createRevision(plan.planId);
      navigate(changePath(place, revision.revisionId));
    } catch (caught) { onView(now); throw caught; }
  });
  const leave = () => act(async () => { if (dirty && selected.length) await save(); navigate(reportPath(place)); });

  const aside = stale ? <DecisionCard title="重新讀取並產生計畫？" actions={<LinkButton primary to={restart}>{baseRevisionId ? "重新產生計畫" : "重新讀取原始碼"}</LinkButton>}><p>會再次使用 Claude。{COST}新計畫需要重新確認。</p></DecisionCard>
    : conflict ? <ConflictDecision onLoad={() => { setConflict(false); setChosen(initial); reload(); }} />
    : !items.length ? <DecisionCard title="改用報告建議" actions={<><LinkButton to={restart}>重新產生計畫</LinkButton><LinkButton primary to={reportPath(place, "export")}>匯出報告</LinkButton></>}><p>可以匯出報告交給開發人員。重新產生會再次使用 Claude。</p></DecisionCard>
    : !selected.length ? <DecisionCard label="等你選擇" title="至少選一項" actions={<Button primary blocked>確認並修改副本</Button>}><p>勾選要修改的項目後，才能確認計畫。</p></DecisionCard>
    : <DecisionCard title={`照勾選的 ${selected.length} 項修改？`} actions={<><Button busy={busy} onClick={() => void leave()}>先不要</Button><Button primary busy={busy} onClick={() => void confirm()}>確認並修改副本</Button></>}>
        <ul>
          <li>會產生新的修改版，只改 {files(selected).join("、")} 的副本。</li><li>這些檔案會送到 Claude API。{COST}</li><li>改完會停在對照頁，不會自動重新測試。</li>
        </ul>
      </DecisionCard>;
  const tag = stale ? <Tag tone="warn" icon="warning">已失效</Tag> : conflict ? <Tag tone="warn">不是最新內容</Tag> : status === "confirmed" ? <Tag tone="ok" icon="check">已確認・第 {version} 版</Tag> : <Tag tone="draft">草稿・第 {version} 版</Tag>;
  const basis = baseRevisionId ? `以修改版第 ${base?.revisionNumber ?? "…"} 版為基礎` : `依你提供的 ${source?.displayName ?? "原始碼"}`;

  return (
    <ProjectFrame page="change" state={place.state} status={stale ? "計畫已失效" : status === "draft" ? "等你確認修改計畫" : undefined} dirty={dirty && !stale} aside={aside}>
      <PageHead title="修改計畫" tag={tag} sub={`${basis}・依 ${formatTime(place.report.run.createdAt)} 的報告`} />
      {loadError && <Failed title="讀不到最新內容，以下是最後讀到的" error={loadError} onRetry={reload} />}
      {conflict && <ConflictNotice subject="計畫" action="確認" />}
      {stale && <Notice tone="warn" title="依據的內容在產生計畫後改過了" live="alert"><p>可能是{baseRevisionId ? "作為基礎的修改版" : "原始檔"}或報告的分析改變。為了避免改錯版本，這份計畫不能再使用。本工具沒有動過你的原始檔。</p></Notice>}
      {error && !stale && !conflict && <ConfirmProblem error={error} confirmed={status === "confirmed"} onReload={reload} />}
      {!stale && source && source.correspondence.relation !== "same_version" && <Notice tone="warn" title="原始碼可能與測試時不同，請逐項核對"><p>你說明的是「{RELATION[source.correspondence.relation]}」：{source.correspondence.note}</p></Notice>}
      {!stale && status === "confirmed" && <Notice title="這份計畫已經確認過"><p>再按一次會依同一份計畫產生另一個修改版；改變勾選會先存成新的一版計畫。</p></Notice>}
      {plan.adjustment && <Card title="你想調整的地方"><p className="pre">{plan.adjustment}</p></Card>}
      <Card title="修改項目" actions={items.length > 0 && `已選 ${selected.length}／${items.length} 項`}>
        {items.length === 0 ? <Empty title="這次沒有可以修改的項目">AI 看過後，沒有找到能在這份原始碼裡修改的問題。原因列在下方。</Empty> : (
          <ul className="stack">
            {items.map((item) => (
              <li key={item.planItemId} className="box plan-item">
                <div className="plan-item-head checks"><label><input type="checkbox" checked={chosen.includes(item.planItemId)} disabled={stale || conflict || busy} onChange={() => toggle(item.planItemId)} /><b>{item.purpose}</b></label><span className="row"><IssueLinks place={place} ids={item.issueIds} issues={issues} /></span></div>
                <dl className="facts">
                  <div><dt>會改的檔案</dt><dd>{item.files.join("、")}</dd></div>
                  <div><dt>怎麼改</dt><dd>{item.approach}</dd></div>
                  <div><dt>問題原因</dt><dd>{item.causeStatus === "confirmed_in_source" ? "已在原始碼找到" : "還不能從原始碼確定，這是推測"}</dd></div>
                  <div><dt>預期效果</dt><dd>{item.expectedEffect}</dd></div>
                  <div><dt>可能取捨</dt><dd>{item.tradeoffs}</dd></div>
                </dl>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {plan.notPlanned.length > 0 && <NotPlanned items={plan.notPlanned} issues={issues} />}
      <Card title="修改範圍">
        <dl className="facts">
          {baseRevisionId ? <div><dt>基礎版本</dt><dd>修改版第 {base?.revisionNumber ?? "…"} 版</dd></div>
            : <><div><dt>原始碼</dt><dd>{source ? `${source.displayName}・入口 ${source.entryHtml}` : "讀取中"}</dd></div><div><dt>與受測版本</dt><dd>{source ? `${RELATION[source.correspondence.relation]}（由你說明）` : "讀取中"}</dd></div></>}
          <div><dt>修改位置</dt><dd>另外複製一份來改，你的原始檔{baseRevisionId && `和修改版第 ${base?.revisionNumber ?? "…"} 版`}保持不變</dd></div>
        </dl>
      </Card>
    </ProjectFrame>
  );
}

function ConfirmProblem({ error, confirmed, onReload }: { error: ApiFailure; confirmed: boolean; onReload: () => void }) {
  if (isUncertain(error)) return <Notice tone="warn" title="沒有收到結果，不確定是否已開始修改" live="alert"><p>{error.message}恢復後請先到「修改介面」查看有沒有新的修改版，不要直接再按一次。</p><Button small onClick={onReload}>重新讀取</Button></Notice>;
  const key = ["api_key_missing", "api_key_rejected"].includes(error.code);
  return <Notice tone={error.retryable || key ? "warn" : "bad"} title={confirmed ? "計畫已確認，但還沒有開始修改" : "計畫沒有確認"} live="alert"><p>{error.message}</p>{key && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}</Notice>;
}
