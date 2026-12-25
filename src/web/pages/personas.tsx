// 受測人設（確認點一）：線框 persona-*。
import { useEffect, useRef, useState } from "react";
import strategyCatalog from "../../../contracts/catalog/persona-strategy.v1.json" with { type: "json" };
import type { PersonaSetView, Personas } from "../../shared/generated/api.schema.d.ts";
import type { Level, Persona } from "../../shared/generated/persona-set.schema.d.ts";
import { type ApiFailure, confirmPersonas, isUncertain, savePersonas } from "../api/client.ts";
import { dismissJob, startPersonas, startTasks } from "../api/jobs.ts";
import { useAction } from "../api/use-action.ts";
import { useProject, type LoadedFacts, type ProjectState } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard } from "../components/decision.tsx";
import { ConfirmDialog, Dialog } from "../components/dialog.tsx";
import { Choice, Select, TextArea, TextField } from "../components/field.tsx";
import { type GenerationProblem, generationProblem, useGenerationFailure } from "../components/generation.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { ConflictDecision, ConflictNotice, COST, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Empty, Working } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { formatTime, textError } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";

const LEVEL: Record<Level, string> = { low: "低", medium: "中", high: "高" };
const LEVELS = (Object.keys(LEVEL) as Level[]).map((value) => ({ value, label: LEVEL[value] }));
const SUB = "由 AI 依簡介與第一個畫面設計，不代表特定真人";
const Simulated = () => <Tag tone="draft">AI 模擬</Tag>;

export function PersonasPage({ projectId }: { projectId: string }) {
  const state = useProject(projectId), failure = useGenerationFailure("personas", state), { facts, jobs } = state;
  if (!facts) return <ProjectPending page="personas" state={state} />;
  const view = facts.personas, problem = failure && generationProblem(failure, "人設");
  const generate = () => startPersonas(projectId, view?.personaSet.version ?? null);
  const again = () => { dismissJob("personas", projectId); state.reload(); };

  if (jobs.personas?.state === "running") return (
    <ProjectFrame page="personas" state={state}>
      <PageHead title="受測人設" tag={<Simulated />} sub={SUB} />
      <Card title="產生人設"><Working title="正在設計 6 位人設">可能需要幾分鐘。可以離開這頁，完成後會保存在這裡。{view && `目前的第 ${view.personaSet.version} 版會保留到新版完成。`}</Working></Card>
    </ProjectFrame>
  );
  if (view) return <PersonaSetPage state={state} facts={facts} view={view} problem={problem} onGenerate={generate} onReload={again} />;

  const site = pathTo({ page: "site", projectId }), reachable = facts.project.accessCheck?.status === "reachable";
  return (
    <ProjectFrame page="personas" state={state} status={problem ? "人設產生失敗" : undefined} aside={
      !reachable ? undefined
      : problem ? <DecisionCard title={problem.next === "settings" ? "先處理 Claude 金鑰" : problem.next === "reload" ? "先重新讀取" : "再試一次？"} actions={<><LinkButton to={site}>回專案資料</LinkButton><NextButton problem={problem} onRetry={generate} onReload={again} /></>}><p>如果一直失敗，請確認 Claude 帳號額度與網路。</p></DecisionCard>
      : <DecisionCard title="產生 6 位人設？" actions={<Button primary onClick={generate}>產生人設</Button>}>
          <ul><li>這一步會送到 Claude API：專案簡介、第一個畫面的截圖與畫面上的文字。</li><li>{COST}</li><li>如果剛才已經開始產生，按下後會接續同一次，不會重複產生。</li></ul>
        </DecisionCard>}>
      <PageHead title="受測人設" tag={<Simulated />} sub={SUB} />
      {problem && <Notice tone={problem.tone} title={problem.title} live="alert"><p>{problem.message}</p></Notice>}
      <Card title="6 位人設">
        {!reachable ? <Empty title="先檢查網址" action={<LinkButton to={site}>前往網址與簡介</LinkButton>}>網址可以開啟後，才能產生人設。</Empty>
          : problem ? <p>專案資料都還在，不需要重新填寫。</p> : <Empty title="還沒有人設">按右側的「產生人設」開始。</Empty>}
      </Card>
    </ProjectFrame>
  );
}

function NextButton({ problem: { next }, onRetry, onReload }: { problem: GenerationProblem; onRetry: () => void; onReload: () => void }) {
  if (next === "settings") return <LinkButton primary to={pathTo({ page: "settings" })}>前往設定</LinkButton>;
  if (next === "reload") return <Button primary onClick={onReload}>重新讀取</Button>;
  return next === "retry" ? <Button primary onClick={onRetry}>再試一次</Button> : null;
}
export { NextButton as GenerationNextButton };

// ---- 已經有人設 ----

type Open = { kind: "edit"; personaId: string } | { kind: "reedit" } | { kind: "regenerate" } | null;
type SetPageProps = { state: ProjectState; facts: LoadedFacts; view: PersonaSetView; problem: GenerationProblem | null; onGenerate: () => void; onReload: () => void };

/** 差異檢查的訊息會寫「第 1 與第 5 位」；找出是哪幾位，方便直接編輯。 */
const similarPersonas = (problems: readonly string[], personas: readonly Persona[]) =>
  personas.filter((_, i) => problems.some((text) => [...text.matchAll(/第 (\d+)/g)].some((match) => Number(match[1]) === i + 1)));

function PersonaSetPage({ state, facts, view, problem, onGenerate, onReload }: SetPageProps) {
  const { personaSet, diversityCheck, contentSha256 } = view, { projectId } = state, { version, personas } = personaSet;
  const [open, setOpen] = useState<Open>(null), [conflict, setConflict] = useState<"確認" | "修改" | null>(null);
  const confirming = useAction(), confirmed = personaSet.status === "confirmed", similar = !diversityCheck.passed;
  const close = () => setOpen(null), editing = open?.kind === "edit" ? personas.find((p) => p.personaId === open.personaId) : null;
  // 產生人設時會先重新開啟網址，所以網址要先能開啟。
  const reachable = facts.project.accessCheck?.status === "reachable";

  const confirm = () => confirming.run(async () => {
    try {
      const next = await confirmPersonas(projectId, { version, contentSha256 });
      // 已經有任務時不自動重新產生，避免蓋掉使用者改過的內容；由任務頁選擇沿用或重新產生。
      if (!facts.tasks) startTasks(projectId, null);
      state.apply({ personas: next });
      navigate(pathTo({ page: "tasks", projectId }));
    } catch (error) {
      if ((error as ApiFailure).code !== "version_conflict") throw error;
      setConflict("確認");
    }
  });
  const saved = (next: PersonaSetView) => { close(); dismissJob("personas", projectId); state.apply({ personas: next }); };
  const loadLatest = () => { close(); setConflict(null); confirming.clear(); state.reload(); };

  const editable = !confirmed && !conflict, regenerate = <Button busy={confirming.busy} blocked={reachable ? null : true} onClick={() => setOpen({ kind: "regenerate" })}>全部重新產生</Button>;
  const aside = conflict ? <ConflictDecision onLoad={loadLatest} /> : confirmed ? <ConfirmedAside state={state} facts={facts} />
    : similar ? <DecisionCard label="等你修正" title="先讓 6 位人設有差異" actions={<>{regenerate}<Button primary blocked>確認並產生任務</Button></>}><p>調整「做事方式」後才能確認。你也可以全部重新產生。</p></DecisionCard>
    : (
      <DecisionCard title="用這 6 位人設？" actions={<>{regenerate}<Button primary busy={confirming.busy} blocked={reachable ? null : true} onClick={() => void confirm()}>{facts.tasks ? "確認人設" : "確認並產生任務"}</Button></>}>
        {!reachable && <p>網址還沒通過檢查，請先到「網址與簡介」檢查網址，再回來確認。</p>}
        {facts.tasks
          ? <ul><li>確認後，原本的測試任務要重新檢視，可以沿用或重新產生。</li><li>這一步不會使用 Claude。</li></ul>
          : <ul><li>確認後，才會依這些人設產生測試任務。</li><li>之後若再修改，任務也要重新確認。</li><li>任務會由 Claude 產生。{COST}</li></ul>}
      </DecisionCard>
    );

  return (
    <ProjectFrame page="personas" state={state} status={conflict ? "內容需要更新" : confirmed ? "人設已確認" : undefined} aside={aside}>
      <PageHead title="受測人設" sub={SUB} tag={confirmed ? <Tag tone="ok" icon="check">已確認</Tag> : <Simulated />}
        actions={confirmed && !conflict && <Button icon="edit" onClick={() => setOpen({ kind: "reedit" })}>修改人設</Button>} />
      {conflict && <ConflictNotice subject="人設" action={conflict} />}
      {problem && !conflict && (
        <Notice tone={problem.tone} title={problem.title} live="alert">
          <p>{problem.message}目前的第 {version} 版沒有改變。</p>
          {problem.next === "settings" && <LinkButton small to={pathTo({ page: "settings" })}>前往設定</LinkButton>}
          {problem.next === "reload" && <Button small onClick={onReload}>重新讀取</Button>}
        </Notice>
      )}
      {confirming.error && <Notice tone="bad" title={isUncertain(confirming.error) ? "沒有收到結果，不確定是否已確認" : "人設沒有確認"} live="alert">
        <p>{confirming.error.message}</p>{confirming.error.details.map((d) => <p key={d.message}>{d.message}</p>)}
        {isUncertain(confirming.error) && <Button small onClick={loadLatest}>重新讀取</Button>}
      </Notice>}
      <Card title="6 位人設" tag={conflict ? <Tag tone="warn">不是最新內容</Tag> : !confirmed && <Tag tone="draft">草稿・第 {version} 版</Tag>}
        actions={confirmed ? `第 ${version} 版${personaSet.confirmation ? `・確認於 ${formatTime(personaSet.confirmation.confirmedAt)}` : ""}` : "固定 6 位，可逐一修改"}>
        {!confirmed && !conflict && (similar ? (
          <Notice tone="warn" title="有人設的做事方式太相似">
            {diversityCheck.problems.map((text) => <p key={text}>{text}</p>)}<p>不調整的話，測出來的結果可能幾乎一樣。</p>
            <div className="row">{similarPersonas(diversityCheck.problems, personas).map((p) => <Button key={p.personaId} small onClick={() => setOpen({ kind: "edit", personaId: p.personaId })}>編輯{p.name}</Button>)}</div>
          </Notice>
        ) : (
          <Notice tone="ok" title="6 位的做事方式有足夠差異"><p>任兩位至少有 {strategyCatalog.minDifferentFieldsPerPair} 項不同。這是程式檢查的，不代表真人一定會這樣做。</p></Notice>
        ))}
        <div className="people">
          {personas.map((persona, i) => <PersonaCard key={persona.personaId} number={i + 1} persona={persona} {...(editable && { onEdit: () => setOpen({ kind: "edit", personaId: persona.personaId }) })} />)}
        </div>
      </Card>
      {personaSet.assumptions.length > 0 && !confirmed && (
        <Card title="AI 做了這些假設">
          <div className="stack"><ul className="bullets">{personaSet.assumptions.map((text, i) => <li key={i}>{text}</li>)}</ul><p className="footnote">不正確時，請編輯人設，或修改簡介後重新產生。</p></div>
        </Card>
      )}
      {editing && <EditPersona persona={editing} projectId={projectId} version={version} seen={contentSha256} personas={personas} onSaved={saved} onLoadLatest={loadLatest}
        onClose={(stale) => { close(); if (stale) setConflict("修改"); }} />}
      {open?.kind === "reedit" && <NewDraft projectId={projectId} version={version} seen={contentSha256} personas={personas} onClose={close} onSaved={saved} onConflict={() => { close(); setConflict("修改"); }} />}
      {open?.kind === "regenerate" && (
        <ConfirmDialog title="要全部重新產生嗎？" confirm="重新產生" cancel="保留目前的人設" onClose={close} onConfirm={() => { close(); onGenerate(); }}>
          <p>會建立第 {version + 1} 版草稿，取代目前的 6 位人設。<b>你在第 {version} 版做的修改不會帶過去，也不能在畫面上還原。</b></p>
          <p>產生失敗時，目前的人設會保留。</p>
          <p>會再次使用 Claude。{COST}</p>
        </ConfirmDialog>
      )}
    </ProjectFrame>
  );
}

function ConfirmedAside({ state, facts }: { state: ProjectState; facts: LoadedFacts }) {
  if (state.jobs.tasks?.state === "running") return undefined;
  const status = facts.tasks?.taskSpecification.status;
  if (status === "confirmed") return undefined;
  return <DecisionCard title={status ? "接著檢視測試任務" : "接著產生測試任務"} actions={<LinkButton primary to={pathTo({ page: "tasks", projectId: state.projectId })}>前往測試任務</LinkButton>}><p>人設已經確認。</p></DecisionCard>;
}

const PersonaCard = ({ number, persona, onEdit }: { number: number; persona: Persona; onEdit?: () => void }) => (
  <article className="persona" aria-label={`人設 ${number}：${persona.name}`}>
    <header><span className="avatar" aria-hidden="true">{number}</span><h3>{persona.name}</h3>{onEdit && <Button icon="edit" aria-label={`編輯 ${persona.name}`} onClick={onEdit} />}</header>
    <p>目標：{persona.goal}</p>
    <div className="row"><Tag tone="outline">產品熟悉 {LEVEL[persona.productFamiliarity]}</Tag><Tag tone="outline">操作經驗 {LEVEL[persona.operationExperience]}</Tag><Tag tone="outline">探索耐心 {LEVEL[persona.explorationPatience]}</Tag></div>
    <div className="quote"><small>做事方式</small>{persona.strategySummary}</div>
  </article>
);

type SaveProps = { projectId: string; version: number; /** 畫面上這一份的 contentSha256 */ seen: string; personas: Personas; onSaved: (view: PersonaSetView) => void };

/** 已確認的內容不能直接改；存一份相同內容，後端就會建立新草稿。 */
function NewDraft({ projectId, version, seen, personas, onClose, onSaved, onConflict }: SaveProps & { onClose: () => void; onConflict: () => void }) {
  const { busy, error, run } = useAction();
  const create = () => run(async () => {
    try { onSaved(await savePersonas(projectId, seen, { baseVersion: version, personas })); }
    catch (caught) { if ((caught as ApiFailure).code !== "version_conflict") throw caught; onConflict(); }
  });
  return (
    <ConfirmDialog title="要修改已確認的人設嗎？" confirm="建立新草稿" busy={busy} onClose={onClose} onConfirm={() => void create()}>
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已建立" : "沒有建立新草稿"} live="alert"><p>{error.message}</p></Notice>}
      <p>會建立新的草稿。測試任務會變成「需重新確認」，確認前不能開始測試。</p>
      <p>已經跑過的報告會保留當時的人設，不受影響。</p>
    </ConfirmDialog>
  );
}

const sameStrategy = (a: Persona["strategy"], b: Persona["strategy"]) => strategyCatalog.fields.every(({ field }) => a[field as keyof typeof a] === b[field as keyof typeof b]);

function EditPersona({ persona, projectId, version, seen, personas, onSaved, onClose, onLoadLatest }: SaveProps & { persona: Persona; onClose: (stale: boolean) => void; onLoadLatest: () => void }) {
  const [draft, setDraft] = useState(persona), [tried, setTried] = useState(0), form = useRef<HTMLDivElement>(null);
  const { busy, error, run } = useAction(), stale = error?.code === "version_conflict";
  const set = (change: Partial<Persona>) => setDraft((old) => ({ ...old, ...change }));
  const wrong = { name: textError(draft.name, 200, "請填寫名稱。"), goal: textError(draft.goal, 4000, "請填寫目標。"), strategySummary: textError(draft.strategySummary, 4000, "請填寫說明。") };
  const shown = (key: keyof typeof wrong) => (tried ? wrong[key] : null);
  useEffect(() => { if (tried) form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(); }, [tried]);

  function submit() {
    setTried((n) => n + 1);
    if (Object.values(wrong).some(Boolean)) return;
    const next = { ...draft, name: draft.name.trim(), goal: draft.goal.trim(), strategySummary: draft.strategySummary.trim() };
    void run(async () => onSaved(await savePersonas(projectId, seen, { baseVersion: version, personas: personas.map((p) => (p.personaId === next.personaId ? next : p)) as Personas })));
  }
  return (
    <Dialog title="編輯人設" size="large" busy={busy} onClose={() => onClose(stale)} onSubmit={submit} footer={stale
      ? <><Button onClick={() => onClose(true)}>關閉</Button><Button primary onClick={onLoadLatest}>載入最新內容</Button></>
      : <><Button busy={busy} onClick={() => onClose(false)}>取消</Button><Button type="submit" primary busy={busy}>{busy ? "儲存中" : "儲存"}</Button></>}>
      <div className="stack" ref={form}>
        {error && (stale
          ? <Notice tone="warn" title="這份人設在其他地方改過了" live="alert"><p>為了避免蓋掉較新的內容，剛才的修改沒有儲存。載入最新內容後，這裡的修改會消失，需要的話請先複製。</p></Notice>
          : <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已儲存" : "人設尚未儲存"} live="alert"><p>{error.message}你輸入的內容還在。</p></Notice>)}
        <TextField label="名稱" value={draft.name} autoComplete="off" error={shown("name")} onChange={(event) => set({ name: event.target.value })} />
        <TextArea label="目標" hint="為什麼來這個網站" rows={2} value={draft.goal} error={shown("goal")} onChange={(event) => set({ goal: event.target.value })} />
        <div className="three">
          <Choice legend="產品熟悉度" look="pills" options={LEVELS} value={draft.productFamiliarity} onChange={(productFamiliarity) => set({ productFamiliarity })} />
          <Choice legend="操作經驗" look="pills" options={LEVELS} value={draft.operationExperience} onChange={(operationExperience) => set({ operationExperience })} />
          <Choice legend="探索耐心" look="pills" options={LEVELS} value={draft.explorationPatience} onChange={(explorationPatience) => set({ explorationPatience })} />
        </div>
        <fieldset className="group">
          <legend>做事方式<small>會直接影響 AI 的操作；只改名稱或目標，做法不會變</small></legend>
          <div className="box three">
            {strategyCatalog.fields.map(({ field, label, options }) => (
              <Select key={field} label={label} value={String(draft.strategy[field as keyof Persona["strategy"]])}
                onChange={(event) => set({ strategy: { ...draft.strategy, [field]: options.find((o) => String(o.value) === event.target.value)!.value } })}>
                {options.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
              </Select>
            ))}
          </div>
        </fieldset>
        <TextArea label="做事方式說明" hint="給你看的白話說明，不送給操作的 AI" rows={2} value={draft.strategySummary} error={shown("strategySummary")} onChange={(event) => set({ strategySummary: event.target.value })} />
        {!sameStrategy(draft.strategy, persona.strategy) && draft.strategySummary === persona.strategySummary && (
          <Notice tone="warn" title="說明還是舊的" live="status"><p>你改了做事方式，但上面的說明沒有改。請核對說明是否仍然正確。</p></Notice>
        )}
        <Notice tone="warn" title="不要寫出答案"><p>請勿寫按鈕位置、正確步驟或上一輪結果，否則測不出真正的障礙。</p></Notice>
      </div>
    </Dialog>
  );
}
