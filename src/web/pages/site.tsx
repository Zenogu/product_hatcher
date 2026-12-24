// 網址與簡介、網址檢查結果：線框 project-new*、access-*。
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Project, UpdateProjectRequest } from "../../shared/generated/api.schema.d.ts";
import { accessScreenshotUrl, ApiFailure, createProject, getSettings, isUncertain, updateProject } from "../api/client.ts";
import { dismissJob, startAccessCheck, startPersonas } from "../api/jobs.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { useProject, type LoadedFacts, type ProjectState } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard } from "../components/decision.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { TextArea, TextField } from "../components/field.tsx";
import { interruptedBy } from "../components/generation.tsx";
import { PageHead, ProjectLayout } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { COST, NoKeyNotice, ProjectFrame, ProjectPending } from "../components/project.tsx";
import { Working } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { formatTime, textLength } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { AccessConditions } from "./conditions.tsx";
import { NAME_MAX, normalizeUrl, SUMMARY_MAX, summaryError, urlError } from "./site-form.ts";

const useSettings = () => useApi("settings", getSettings).data;

export function NewProjectPage() {
  return (
    <SiteForm project={null} frame={({ status, dirty, aside, children }) => (
      <ProjectLayout page="site" name="新專案" status={status ?? "等你填寫"} {...(dirty && { saved: "尚未儲存" as const })} aside={aside}>{children}</ProjectLayout>
    )} />
  );
}

export function SitePage({ projectId }: { projectId: string }) {
  const state = useProject(projectId), [editing, setEditing] = useState(false);
  // 產生人設或任務時發現網址打不開，會被帶到這裡；原因只說明一次。
  const [interrupted, setInterrupted] = useState<"人設" | "任務" | null>(null), stopped = interruptedBy(state);
  useEffect(() => {
    if (!stopped) return;
    setInterrupted(stopped === "personas" ? "人設" : "任務");
    dismissJob(stopped, projectId);
  }, [stopped]);
  const { facts, jobs } = state;
  if (!facts) return <ProjectPending page="site" state={state} />;

  const checking = jobs.access?.state === "running", failure = jobs.access?.state === "failed" ? jobs.access.error : null;
  const check = () => { setInterrupted(null); setEditing(false); startAccessCheck(projectId); };
  if (editing || checking || !facts.project.accessCheck) return (
    <SiteForm key={`${facts.project.version}`} project={facts.project} hasPersonas={Boolean(facts.personas)} checking={checking} failure={failure} onCheck={check}
      onSaved={(project) => state.apply({ project })} onReload={() => { dismissJob("access", projectId); state.reload(); }}
      {...(editing && { onCancel: () => setEditing(false) })}
      frame={({ status, dirty, aside, children }) => <ProjectFrame page="site" state={state} status={status} dirty={dirty} aside={aside}>{children}</ProjectFrame>} />
  );
  return <AccessResult state={state} facts={facts} check={facts.project.accessCheck} interrupted={interrupted} failure={failure} onEdit={() => setEditing(true)} onCheck={check} />;
}

// ---- 輸入 ----

type Frame = (parts: { status: string | undefined; dirty: boolean; aside?: ReactNode; children: ReactNode }) => ReactNode;
type SiteFormProps = {
  /** 還沒建立時為 null。 */
  project: Project | null;
  hasPersonas?: boolean; checking?: boolean; failure?: ApiFailure | null;
  onCheck?: () => void; onSaved?: (project: Project) => void; onReload?: () => void; onCancel?: () => void;
  frame: Frame;
};

function SiteForm({ project, hasPersonas = false, checking = false, failure = null, onCheck, onSaved, onReload, onCancel, frame }: SiteFormProps) {
  const settings = useSettings(), formId = useId(), form = useRef<HTMLFormElement>(null);
  const [url, setUrl] = useState(project?.url ?? ""), [summary, setSummary] = useState(project?.summary ?? ""), [name, setName] = useState("");
  const [touched, setTouched] = useState({ url: false, summary: false }), [refused, setRefused] = useState<{ url: string; message: string } | null>(null);
  const [confirming, setConfirming] = useState(false), { busy, error, run } = useAction();

  const wrong = {
    url: refused?.url === url ? refused.message : touched.url && url.trim() ? urlError(url) : null,
    summary: (touched.summary && summary.trim()) || textLength(summary) > SUMMARY_MAX ? summaryError(summary) : null,
  };
  const empty = !url.trim() || !summary.trim(), invalid = Boolean(wrong.url || wrong.summary);
  const dirty = project ? url !== project.url || summary !== project.summary : Boolean(url || summary || name);
  // 錯誤顯示出來之後才移動焦點。
  const [shownErrors, setShownErrors] = useState(0), showError = () => setShownErrors((n) => n + 1);
  useEffect(() => { if (shownErrors) form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(); }, [shownErrors]);

  function submit(confirmed = false) {
    const nextUrl = normalizeUrl(url);
    setTouched({ url: true, summary: true });
    if (!nextUrl || summaryError(summary)) return showError();
    const body = { url: nextUrl, summary: summary.trim() };
    const changed = !project || project.url !== body.url || project.summary !== body.summary;
    if (changed && hasPersonas && !confirmed) return setConfirming(true);
    setConfirming(false);
    void run(async () => {
      try {
        if (!project) {
          const made = await createProject({ ...body, name: name.trim() || null });
          startAccessCheck(made.projectId);
          return navigate(pathTo({ page: "site", projectId: made.projectId }), { replace: true });
        }
        if (changed) onSaved?.(await updateProject(project.projectId, { baseVersion: project.version, ...body } satisfies UpdateProjectRequest));
        onCheck?.();
      } catch (caught) {
        const detail = caught instanceof ApiFailure && caught.details.find((item) => item.path === "/url");
        if (!detail) throw caught;
        setRefused({ url, message: detail.message });
        showError();
      }
    });
  }

  const noKey = settings?.apiKeyConfigured === false;
  const checkButton = (primary = true, blocked = false) => <Button type="submit" form={formId} primary={primary} busy={busy} blocked={blocked}>{busy ? "儲存中" : "檢查網址"}</Button>;
  const cancel = onCancel && <Button busy={busy} onClick={onCancel}>取消</Button>;
  const aside = checking ? undefined
    : invalid ? <DecisionCard label="等你修正" title={wrong.url ? "先修正網址" : "先修正簡介"} actions={<>{cancel}{checkButton(true, true)}</>}><p>標示紅框的欄位修正後，才能繼續。</p></DecisionCard>
    : empty ? <DecisionCard label="等你填寫" title="填好網址與簡介" actions={<>{cancel}{checkButton(true, true)}</>}><p>網址與簡介都填寫後，就能檢查網址。檢查只會開啟頁面看一眼，還不會開始測試。</p></DecisionCard>
    : noKey && !onCancel ? <DecisionCard title="先檢查網址，或先設定金鑰" actions={<><LinkButton to={pathTo({ page: "settings" })}>設定金鑰</LinkButton>{checkButton()}</>}><p>兩件事的順序不影響結果。檢查網址不需要金鑰。</p></DecisionCard>
    : <DecisionCard title="檢查這個網址？" actions={<>{cancel}{checkButton()}</>}><ul><li>測試瀏覽器會開啟網址，確認能不能進入。</li><li>這一步不會使用 Claude。</li></ul></DecisionCard>;
  const status = checking ? undefined : invalid ? "等你修正資料" : empty ? "等你填寫" : failure ? "網址檢查沒有完成" : "等你檢查網址";

  return frame({ status, dirty: dirty && !checking, aside, children: (
    <>
      <PageHead title="要測哪個網站？" sub="只需要網址與簡介；原始碼等到要修改介面時才需要" />
      {error && (error.code === "version_conflict"
        ? <Notice tone="warn" title="專案資料在其他地方改過了" live="alert"><p>剛才的修改沒有儲存。載入最新內容後，這裡輸入的文字會消失，需要的話請先複製。</p><Button small onClick={onReload}>載入最新內容</Button></Notice>
        : <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已儲存" : "資料尚未儲存"} live="alert"><p>{error.message}{isUncertain(error) && !project && "恢復後請先到「所有專案」查看，避免重複建立。"}</p></Notice>)}
      {!error && failure && !checking && <CheckFailed error={failure} />}
      {!checking && settings?.browserReady === false && <Notice tone="warn" title="測試瀏覽器還沒準備好"><p>可以先填寫並儲存，但網址檢查會失敗。請依安裝說明安裝測試瀏覽器，再重新啟動本工具。</p></Notice>}
      {!checking && noKey && <NoKeyNotice>可以先檢查網址，但產生人設需要金鑰。</NoKeyNotice>}
      {checking && <Card title="檢查網址"><Working title={`正在開啟 ${new URL(project!.url).host}`}>離開這頁也會繼續檢查，完成後會保存結果。</Working></Card>}
      <form id={formId} ref={form} noValidate onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <Card title="受測網址" number={1}>
          <div className="stack">
            <TextField label="網址" hint="測試瀏覽器要能開啟；可以是正式站、測試站或本機網址" type="url" placeholder="https://" autoComplete="off" spellCheck={false} disabled={checking} readOnly={busy}
              value={url} error={wrong.url} onChange={(event) => setUrl(event.target.value)} onBlur={() => setTouched((old) => ({ ...old, url: true }))} />
            {!project && (
              <TextField label="專案名稱" hint="選填；沒填會顯示網址的主機名稱，之後可以改" placeholder="例如：官網改版" autoComplete="off" maxLength={NAME_MAX} readOnly={busy} value={name} onChange={(event) => setName(event.target.value)} />
            )}
          </div>
        </Card>
        <Card title="專案簡介" number={2}>
          <div className="stack">
            <TextArea label="簡介" hint={`幾句話即可；會送到 Claude API${textLength(summary) > SUMMARY_MAX * 0.9 ? `・${textLength(summary)}／${SUMMARY_MAX} 字` : ""}`} rows={5} placeholder="這個產品做什麼、主要給誰用、希望他們完成什麼事"
              disabled={checking} readOnly={busy} value={summary} error={wrong.summary} onChange={(event) => setSummary(event.target.value)} onBlur={() => setTouched((old) => ({ ...old, summary: true }))} />
            <div className="row"><span className="footnote">建議寫到</span><Tag>產品用途</Tag><Tag>主要使用者</Tag><Tag>希望完成的事</Tag></div>
          </div>
        </Card>
      </form>
      {confirming && (
        <ConfirmDialog title="要修改專案資料嗎？" confirm="儲存並檢查網址" onClose={() => setConfirming(false)} onConfirm={() => submit(true)}>
          <p>人設與任務要重新確認：人設會變成內容相同的新草稿，任務會變成「需重新確認」。內容都會保留。</p>
          <p>已經跑過的報告會保留當時的設定，不受影響。</p>
        </ConfirmDialog>
      )}
    </>
  ) });
}

const CheckFailed = ({ error }: { error: ApiFailure }) => (
  <Notice tone="bad" title="這次沒有檢查完成" live="alert"><p>{error.message}專案資料已經儲存，可以再檢查一次。這不代表網站有問題。</p></Notice>
);

// ---- 檢查結果 ----

type Check = NonNullable<Project["accessCheck"]>;
type Advice = { tone: "warn" | "bad"; title: string; explain: string; list?: { title: string; items: string[] }; decision: string; hint: string; edit: string; primary: "edit" | "check" };
const ADVICE: Record<Exclude<Check["status"], "reachable">, Advice> = {
  unreachable: {
    tone: "bad", title: "打不開這個網址", explain: "這是連線問題，不代表網站不好用。",
    list: { title: "可以先確認", items: ["網址有沒有打錯", "測試站或本機網站是否已啟動", "是否需要公司網路或 VPN"] },
    decision: "修正後再檢查一次", hint: "網址能開啟之前，無法產生人設。", edit: "修改網址", primary: "check",
  },
  // 產生人設時一定用沒有登入的瀏覽器看起始頁，所以補上帳號也不會通過；不可以在這裡請使用者提供帳號。
  login_required: {
    tone: "warn", title: "起始頁需要登入，目前無法產生人設",
    explain: "產生人設時，測試瀏覽器會在沒有登入的狀態下看起始頁。第一版還不能先登入再看，所以補上測試帳號也無法繼續。",
    list: { title: "可以這樣做", items: ["把網址改成不用登入就能看的頁面，例如首頁或介紹頁", "要測登入後的功能：網址通過檢查後，再新增登入條件，並在任務中選擇測試帳號", "整個網站都要登入時，請網站管理者提供起始頁不用登入的測試站"] },
    decision: "換一個不用登入的起始頁", hint: "網站改成不用登入後，也可以直接再檢查一次。", edit: "修改網址", primary: "edit",
  },
  access_denied: {
    tone: "bad", title: "網站拒絕開啟", explain: "可能只開放給特定網路或帳號。",
    decision: "取得權限後再檢查一次", hint: "請向網站管理者確認存取方式。本工具不會繞過限制。", edit: "修改網址", primary: "check",
  },
  human_verification_required: {
    tone: "warn", title: "網站要求真人驗證", explain: "頁面出現「我不是機器人」這類檢查。本工具不會繞過。",
    list: { title: "可以這樣做", items: ["改用沒有真人驗證的測試站", "請網站管理者替測試環境關閉驗證"] },
    decision: "換一個可以測試的網址", hint: "驗證關閉後，也可以直接再檢查一次。", edit: "修改網址", primary: "edit",
  },
};

type ResultProps = { state: ProjectState; facts: LoadedFacts; check: Check; interrupted: "人設" | "任務" | null; failure: ApiFailure | null; onEdit: () => void; onCheck: () => void };

function AccessResult({ state, facts, check, interrupted, failure, onEdit, onCheck }: ResultProps) {
  const { project } = facts, { projectId } = state, settings = useSettings();
  const advice = check.status === "reachable" ? null : ADVICE[check.status];
  const noKey = settings?.apiKeyConfigured === false && !facts.personas;

  const aside = advice
    ? (
      <DecisionCard title={advice.decision} actions={advice.primary === "edit"
        ? <><Button onClick={onCheck}>再檢查一次</Button><Button primary onClick={onEdit}>{advice.edit}</Button></>
        : <><Button onClick={onEdit}>{advice.edit}</Button><Button primary onClick={onCheck}>再檢查一次</Button></>}><p>{advice.hint}</p></DecisionCard>
    ) : <ReachableDecision state={state} facts={facts} noKey={noKey} onEdit={onEdit} />;

  return (
    <ProjectFrame page="site" state={state} aside={aside}>
      <PageHead title="網址檢查結果" sub={`檢查時間 ${formatTime(check.checkedAt)}`} />
      {interrupted && <Notice tone="warn" title={`剛才沒有產生${interrupted}`} live="alert"><p>產生前會重新開啟網址，這次沒有通過。沒有使用 Claude{facts.personas ? "，已有的內容都還在" : ""}。</p></Notice>}
      {failure && <CheckFailed error={failure} />}
      {advice
        ? <Notice tone={advice.tone} title={advice.title}><p>{check.message}</p><p>{advice.explain}</p></Notice>
        : <Notice tone="ok" title="可以開啟"><p>{check.message}</p></Notice>}
      {noKey && !advice && <NoKeyNotice>網址可以開啟，但產生人設需要金鑰。</NoKeyNotice>}
      {advice?.list && <Card title={advice.list.title}><ul className="bullets">{advice.list.items.map((item) => <li key={item}>{item}</li>)}</ul></Card>}
      {check.screenshotPath && <Screenshot key={check.checkedAt} src={accessScreenshotUrl(projectId, check.checkedAt)} />}
      <Card title="專案內容" actions={<Button small icon="edit" onClick={onEdit}>修改</Button>}>
        <dl className="facts">
          <div><dt>網址</dt><dd>{project.url}</dd></div>
          {check.finalUrl && <div><dt>實際抵達</dt><dd>{check.finalUrl}</dd></div>}
          <div><dt>簡介</dt><dd className="pre">{project.summary}</dd></div>
        </dl>
      </Card>
      {!advice && <AccessConditions facts={facts} onStale={state.reload} onSaved={(next) => { state.apply({ project: next }); onCheck(); }} />}
    </ProjectFrame>
  );
}

function ReachableDecision({ state, facts, noKey, onEdit }: { state: ProjectState; facts: LoadedFacts; noKey: boolean; onEdit: () => void }) {
  const personas = pathTo({ page: "personas", projectId: state.projectId });
  if (state.jobs.personas?.state === "running") return undefined;
  if (facts.personas) return (
    <DecisionCard title={facts.personas.personaSet.status === "confirmed" ? "網址可以使用" : "接著確認人設"} actions={<LinkButton primary to={personas}>查看人設</LinkButton>}>
      <p>{facts.personas.personaSet.status === "confirmed" ? "人設已經確認，不需要重新產生。" : "6 位人設已經產生，等你確認。"}</p>
    </DecisionCard>
  );
  const generate = () => { startPersonas(state.projectId, null); navigate(personas); };
  return (
    <DecisionCard title="用這些資料產生 6 位人設？" actions={<><Button onClick={onEdit}>修改資料</Button>{noKey ? <LinkButton primary to={pathTo({ page: "settings" })}>設定金鑰</LinkButton> : <Button primary onClick={generate}>產生人設</Button>}</>}>
      <ul><li>這一步會送到 Claude API：專案簡介、第一個畫面的截圖與畫面上的文字。</li><li>{COST}</li></ul>
    </DecisionCard>
  );
}

/** 讀不到圖片就隱藏整張卡片，不放替代圖。 */
function Screenshot({ src }: { src: string }) {
  const [missing, setMissing] = useState(false);
  if (missing) return null;
  return <Card title="看到的第一個畫面"><div className="shot"><img src={src} alt="測試瀏覽器開啟網址後看到的第一個畫面" onError={() => setMissing(true)} /></div></Card>;
}
