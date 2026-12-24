// 修改結果：進度、前後對照、檔案差異、失敗、結束、再次修改與用修改版重測。線框 revision-*、retest-revision*。
import { useEffect, useState } from "react";
import type { PlanView } from "../../shared/generated/api.schema.d.ts";
import type { Revision } from "../../shared/generated/change.schema.d.ts";
import { ApiFailure, isUncertain } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard, QuietCard } from "../components/decision.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { COST, NoKeyNotice, ProjectFrame } from "../components/project.tsx";
import { Failed, Loading, Working } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { activeRun } from "../flow.ts";
import { formatTime } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { AgainForm, PlanJobGate, type Ready } from "./change.tsx";
import { captureUrl, checkRevisionTest, createRun, downloadRevision, getPlan, getRevision, openPreview } from "./change-api.ts";
import { changePath, Checks, FileDiff, IssueLinks, Pending, reportPath } from "./change-parts.tsx";
import { FAILURE, issueNumbers, limitLabel, NOT_CAPTURED, type Numbered, originalText } from "./change-text.ts";
import { DownloadProblem } from "./report.tsx";

const POLL = 1500, PEOPLE = 6;
type Items = PlanView["changePlan"]["items"];
type Props = { place: Ready; revision: Revision; items: Items };

export function RevisionPages({ place, revisionId, sub }: { place: Ready; revisionId: string; sub: string }) {
  const { data: revision, error, loading, reload } = useApi(`revision:${revisionId}`, (signal) => getRevision(revisionId, signal));
  const plan = useApi(`plan-of:${revision?.planId}`, async (signal) => (revision ? getPlan(revision.planId, signal) : null)).data?.changePlan;
  const working = revision !== null && !["ready", "failed"].includes(revision.status);
  // 修改在後端進行，離開頁面也不會中斷；這裡只查詢狀態。
  useEffect(() => {
    if (!working || loading) return;
    const timer = setTimeout(reload, POLL);
    return () => clearTimeout(timer);
  }, [working, loading]);

  if (!revision || revision.runId !== place.runId) return <Pending place={place} title="修改結果" error={error} missing={Boolean(revision)} onRetry={reload} />;
  const props: Props = { place, revision, items: plan?.items ?? [] };
  if (working) return <Progress {...props} error={error} reload={reload} />;
  if (revision.status === "failed") return <FailedRevision {...props} />;
  if (sub === "again") return <Again {...props} />;
  if (sub === "test") return <Retest {...props} />;
  return sub === "done" ? <Done {...props} /> : <Result {...props} />;
}

// ---- 進行中 ----

const STAGES = [["applying", "複製並修改檔案"], ["checking", "執行 5 項基本檢查"], ["capturing", "拍下修改前後的畫面"]] as const;
function Progress({ place, revision, error, reload }: Props & { error: ApiFailure | null; reload: () => void }) {
  const now = STAGES.findIndex(([status]) => status === revision.status);
  return (
    <ProjectFrame page="change" state={place.state} status="正在修改副本">
      <PageHead title="正在修改副本" tag={<Tag tone="outline">修改版第 {revision.revisionNumber} 版</Tag>} sub="依你確認的計畫" />
      {error && <Failed title="讀不到最新進度，以下是最後讀到的" error={error} onRetry={reload} />}
      <Card title="修改狀態"><Working title="正在修改並檢查">可以離開這頁。完成後會停在對照頁，不會自動重新測試，也不會再改。本工具只改副本，不會寫入你的原始檔。</Working></Card>
      <Card title="進度">
        <ol className="rows">{STAGES.map(([status, text], i) => <li key={status}><div>{i + 1}. {text}</div>{i < now ? <Tag tone="ok" icon="check">完成</Tag> : i === now ? <Tag tone="active" icon="spinner">進行中</Tag> : <Tag icon="clock">等待中</Tag>}</li>)}</ol>
      </Card>
    </ProjectFrame>
  );
}

// ---- 失敗 ----

function FailedRevision({ place, revision }: Props) {
  const failure = revision.error ? FAILURE[revision.error.code] : null, retry = failure?.next === "retry";
  return (
    <ProjectFrame page="change" state={place.state} status="修改沒有完成" aside={
      <DecisionCard title="要怎麼處理？" actions={<><LinkButton to={retry ? reportPath(place) : changePath(place, revision.planId)}>{retry ? "回報告" : "回原計畫"}</LinkButton><LinkButton primary to={retry ? changePath(place, revision.planId) : changePath(place)}>{retry ? "回計畫再試一次" : "重新產生計畫"}</LinkButton></>}>
        <p>{retry ? "同一份計畫可以再做一次；開始前仍會先讓你確認。" : "可以重新產生計畫，或回原計畫只選較少的項目。"}會再次使用 Claude。{COST}</p>
      </DecisionCard>}>
      <PageHead title="修改沒有完成" tag={<><Tag tone="outline">修改版第 {revision.revisionNumber} 版</Tag><Tag tone="bad" icon="warning">失敗</Tag></>} sub="副本保留供查看，不能預覽或下載成品" />
      <Notice tone="bad" title={failure?.title ?? "修改沒有完成"} live="alert"><p>{revision.error?.message}</p><p>{originalText(revision)}</p></Notice>
      {revision.checks.length > 0 && <Checks checks={revision.checks} />}
    </ProjectFrame>
  );
}

// ---- 完成：對照與檔案差異 ----

/** 下載修改檔；回傳按鈕與失敗說明，放在各自適合的位置。 */
function useDownload(revision: Revision) {
  const { busy, error, run } = useAction(), [done, setDone] = useState("");
  const start = () => { setDone(""); void run(async () => { await downloadRevision(revision); setDone("修改檔已交給瀏覽器下載。"); }); };
  return {
    button: <Button icon="download" busy={busy} onClick={start}>{busy ? "準備中" : "下載修改檔 ZIP"}</Button>,
    feedback: <>{error && <DownloadProblem title="下載失敗，修改版仍保留" error={error} />}<p className="message" role="status">{done}</p></>,
  };
}

/** 預覽要先由後端準備。分頁在按下時就開好，否則會被瀏覽器擋下；失敗就關掉。 */
function usePreview(revisionId: string) {
  const { busy, error, run } = useAction(), [noBefore, setNoBefore] = useState(false), [blocked, setBlocked] = useState(false);
  const open = (side: "before" | "after", page: string) => {
    if (busy) return;
    const tab = window.open("about:blank", "_blank");
    setBlocked(!tab);
    if (!tab) return;
    tab.opener = null;
    void run(async () => {
      try {
        const { beforeUrl, afterUrl } = await openPreview(revisionId), url = side === "before" ? beforeUrl : afterUrl;
        setNoBefore(beforeUrl === null);
        if (url) tab.location.replace(new URL(`/${page.split("/").map(encodeURIComponent).join("/")}`, url).href); else tab.close();
      } catch (caught) { tab.close(); throw caught; }
    });
  };
  const buttons = (page: string) => (
    <div className="row start">
      <Button small busy={busy} blocked={noBefore && "原本的檔案已經改變，無法開啟當時的版本"} onClick={() => open("before", page)}>開啟修改前<span className="sr-only">：{page}</span></Button>
      <Button small busy={busy} onClick={() => open("after", page)}>開啟修改後<span className="sr-only">：{page}</span></Button>
    </div>
  );
  const feedback = <>
    {blocked && <Notice tone="warn" title="瀏覽器擋下了新分頁" live="alert"><p>請允許這個網址開啟新分頁，再按一次。</p></Notice>}
    {error && <Notice tone="warn" title="現在無法開啟預覽" live="alert"><p>{error.code === "revision_not_ready" ? "這個修改版的檔案在完成後被改過，不能再預覽。已保存的截圖不受影響。" : error.message}</p></Notice>}
  </>;
  return { buttons, feedback };
}

const CHANGE = { changed: <Tag tone="ok">畫面有改變</Tag>, same: <Tag>截圖看起來相同</Tag>, not_comparable: <Tag tone="warn" icon="warning">無法對照</Tag> };
type Comparison = Revision["pageComparisons"][number];

function Capture({ revisionId, comparison, side }: { revisionId: string; comparison: Comparison; side: "before" | "after" }) {
  const [broken, setBroken] = useState(false), shot = comparison[side], name = side === "before" ? "修改前" : "修改後";
  const missing = shot.status === "failed" ? NOT_CAPTURED[shot.reason] : broken ? "圖片檔可能已被移走或損壞。" : null;
  return (
    <div className="capture">
      <p><b>{name}</b></p>
      {missing ? <div className="box no-capture"><h3>{shot.status === "failed" ? "沒有拍到這一頁" : "截圖無法讀取"}</h3><p>原因：{missing}</p><p className="footnote">這不代表修改失敗，請直接開啟查看。</p></div>
        : <img src={captureUrl(revisionId, comparison.comparisonId, side)} alt={`${comparison.pagePath} ${name}的畫面`} width={comparison.viewport.width} height={comparison.viewport.height} onError={() => setBroken(true)} />}
    </div>
  );
}

function Comparisons({ place, revision, items, issues, preview }: Props & { issues: Numbered; preview: ReturnType<typeof usePreview> }) {
  return revision.pageComparisons.map((c) => {
    const ids = [...new Set(items.filter((i) => c.planItemIds.includes(i.planItemId)).flatMap((i) => i.issueIds))];
    return (
      <Card key={c.comparisonId} title={c.pagePath} tag={CHANGE[c.visualChange]} actions={<>{c.role === "entry" && "入口頁"}<IssueLinks place={place} ids={ids} issues={issues} /></>}>
        <div className="two"><Capture revisionId={revision.revisionId} comparison={c} side="before" /><Capture revisionId={revision.revisionId} comparison={c} side="after" /></div>
        <p className="footnote shot-note">{c.viewport.width} × {c.viewport.height}・{c.scroll.y > 0 ? `往下捲 ${c.scroll.y} px 的位置` : "頁首"}・用相同條件拍攝，沒有登入或點擊</p>
        {c.visualChange === "same" && <Notice title="效果可能要操作後才看得到"><p>兩張截圖看起來相同。請在新分頁開啟修改後的版本，實際操作看看。</p></Notice>}
        {c.previewLimits.length > 0 && <Notice tone="warn" title="這一頁在預覽中可能不完整"><ul className="bullets">{c.previewLimits.map((code) => <li key={code}>{limitLabel(code)}</li>)}</ul></Notice>}
        {preview.buttons(c.pagePath)}
      </Card>
    );
  });
}

function Result({ place, revision, items }: Props) {
  const [tab, setTab] = useState<"compare" | "diff">("compare"), download = useDownload(revision), preview = usePreview(revision.revisionId), issues = issueNumbers(place.report.analysis.issues);
  const applied = items.filter((i) => revision.files.some((f) => f.planItemIds.includes(i.planItemId))), missed = revision.pageComparisons.filter((c) => c.visualChange === "not_comparable").length;
  const { target } = place.report.run.snapshot;
  return (
    <ProjectFrame page="change" state={place.state} status="修改版已就緒" aside={<>
      <DecisionCard title="看過就可以結束了" actions={<LinkButton primary to={changePath(place, `${revision.revisionId}/done`)}>到此結束</LinkButton>}><p>修改版已經存好。不會自動重新測試，也不會再修改。</p></DecisionCard>
      <QuietCard title="也可以（選用）">
        <p>兩項都會先讓你確認，並使用 Claude、由你的帳號付費。</p>
        <div className="row options"><LinkButton small to={changePath(place, `${revision.revisionId}/test`)}>用修改版重新測試</LinkButton>{target.kind !== "revision" && <LinkButton small to={changePath(place, `${revision.revisionId}/again`)}>再次修改</LinkButton>}</div>
        {target.kind === "revision" && <p>要再次修改這一版，請先用它重新測試；目前的報告測的是第 {target.revisionNumber} 版。</p>}
      </QuietCard></>}>
      <PageHead title="修改完成" tag={<><Tag tone="outline">修改版第 {revision.revisionNumber} 版</Tag><Tag tone="ok" icon="check">副本已就緒</Tag></>} sub={`改了 ${revision.files.length} 個檔案的副本・${originalText(revision)}`} actions={download.button} />
      {download.feedback}{preview.feedback}
      {missed > 0 && <Notice tone="warn" title={`${missed} 頁沒有完整拍到前後畫面`}><p>修改與檢查都已完成，只是少了截圖。</p></Notice>}
      <nav className="row tabs" aria-label="修改結果分頁">
        {([["compare", "對照"], ["diff", "檔案差異"]] as const).map(([id, text]) => <Button key={id} small primary={tab === id} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{text}</Button>)}
      </nav>
      {tab === "diff" ? revision.files.map((file) => <FileDiff key={file.path} file={file} purposes={items.filter((i) => file.planItemIds.includes(i.planItemId)).map((i) => i.purpose)} />) : <>
        <Comparisons place={place} revision={revision} items={items} issues={issues} preview={preview} />
        {revision.omittedPages.length > 0 && <Card title={`另外 ${revision.omittedPages.length} 頁沒有拍`}><p>受影響的頁面較多，只拍了一部分。以下頁面請自行開啟查看：</p><ul className="rows">{revision.omittedPages.map((page) => <li key={page}><div>{page}</div>{preview.buttons(page)}</li>)}</ul></Card>}
        {applied.length > 0 && (
          <Card title={`這次改了 ${applied.length} 項`}>
            <table className="history">
              <thead><tr><th scope="col">修改</th><th scope="col">對應報告</th><th scope="col">預期效果</th><th scope="col">檔案</th></tr></thead>
              <tbody>{applied.map((item) => <tr key={item.planItemId}><td>{item.purpose}</td><td>{item.issueIds.map((id) => <div key={id}><IssueLinks place={place} ids={[id]} issues={issues} />　{issues.get(id)?.title}</div>)}</td><td>{item.expectedEffect}</td><td>{revision.files.filter((f) => f.planItemIds.includes(item.planItemId)).map((f) => <div key={f.path}>{f.path}</div>)}</td></tr>)}</tbody>
            </table>
          </Card>
        )}
        <Notice title="預覽打不開或不完整時"><p>需要外部資料或登入的功能，在預覽裡可能無法使用。</p></Notice>
        <Notice tone="warn" title="還沒驗證"><p>問題是否真的解決，要重新測試才知道。基本檢查只確認檔案能開啟。</p></Notice>
        <Checks checks={revision.checks} />
      </>}
    </ProjectFrame>
  );
}

// ---- 到此結束 ----

function Done({ place, revision }: Props) {
  const download = useDownload(revision);
  return (
    <ProjectFrame page="change" state={place.state} status="修改版已就緒" aside={
      <QuietCard title="目前沒有要你決定的事"><p>要重新測試或再次修改時，隨時可從專案總覽打開這個修改版。</p><div className="row options"><LinkButton small to={pathTo({ page: "overview", projectId: place.projectId })}>回專案總覽</LinkButton><LinkButton small to={changePath(place, revision.revisionId)}>回對照頁</LinkButton></div></QuietCard>}>
      <PageHead title="已完成" tag={<Tag tone="ok" icon="check">修改版第 {revision.revisionNumber} 版</Tag>} sub="沒有未完成的事，現在可以關閉本工具" />
      {download.feedback}
      <Card title="帶走成果">
        <ul className="rows">
          <li><div><h3>修改後的網站</h3><p className="footnote">完整修改版、檔案差異、前後截圖（ZIP）</p></div>{download.button}</li>
          <li><div><h3>測試報告</h3><p className="footnote">報告、畫面證據與測試紀錄</p></div><LinkButton to={reportPath(place, "export")}>匯出報告</LinkButton></li>
        </ul>
      </Card>
      <Card title="目前狀態">
        <dl className="facts">
          <div><dt>原始檔</dt><dd>{originalText(revision)}</dd></div>
          <div><dt>修改版</dt><dd>已存在這台電腦，之後從專案總覽可以再打開</dd></div>
          <div><dt>是否上線</dt><dd>沒有。要使用修改版，請自行把檔案放到網站</dd></div>
          <div><dt>問題是否解決</dt><dd>這份報告是修改前的結果，要用修改版重新測試才知道</dd></div>
        </dl>
      </Card>
    </ProjectFrame>
  );
}

// ---- 再次修改 ----

function Again({ place, revision }: Props) {
  const { target } = place.report.run.snapshot, back = changePath(place, revision.revisionId);
  if (target.kind === "revision") return (
    <ProjectFrame page="change" state={place.state} aside={<DecisionCard title="先重新測試這一版" actions={<><LinkButton to={back}>回對照頁</LinkButton><LinkButton primary to={changePath(place, `${revision.revisionId}/test`)}>用修改版重新測試</LinkButton></>}><p>有了第 {revision.revisionNumber} 版的報告，就能從那份報告再次修改。</p></DecisionCard>}>
      <PageHead title="再次修改" /><Notice tone="warn" title={`目前不能直接再改第 ${revision.revisionNumber} 版`}><p>這份報告測的是修改版第 {target.revisionNumber} 版，只能用來改那一版。</p></Notice>
    </ProjectFrame>
  );
  return <PlanJobGate place={place}>{(job) => <AgainForm place={place} job={job} revision={{ id: revision.revisionId, number: revision.revisionNumber }} sourceId={revision.sourceId} needsReason back={back} />}</PlanJobGate>;
}

// ---- 用修改版重新測試 ----

const TESTABLE = { ready: <Tag tone="ok" icon="check">沒發現限制</Tag>, limited: <Tag tone="warn" icon="warning">有限制</Tag>, cannot_run: <Tag tone="bad" icon="cross">不能測</Tag> };
function Retest({ place, revision }: Props) {
  const { data: check, error, reload } = useApi(`test:${revision.revisionId}`, (signal) => checkRevisionTest(revision.revisionId, signal)), { busy, error: failed, run } = useAction();
  const { projectId, state } = place, back = changePath(place, revision.revisionId), active = activeRun(state.facts!.runs), name = `修改版第 ${revision.revisionNumber} 版`;
  const start = () => void run(async () => {
    const { run: next } = await createRun({ target: { kind: "revision", revisionId: revision.revisionId }, projectId, personaSetVersion: check!.personaSetVersion, taskSpecVersion: check!.taskSpecVersion, limits: null, baseRunId: check!.baseRunId });
    navigate(pathTo({ page: "run", projectId, runId: next.runId }));
  });
  const aside = !check ? <QuietCard title="正在確認能不能測"><p>由程式檢查，不會使用 Claude。</p></QuietCard>
    : !check.canStart ? <DecisionCard title="換一種方式？" actions={<LinkButton primary to={back}>回對照頁</LinkButton>}><p>目前還沒有使用 Claude，也沒有建立新的一輪。</p></DecisionCard>
    : active ? <DecisionCard title="先處理執行中的測試" actions={<><LinkButton to={back}>取消</LinkButton><LinkButton primary to={pathTo({ page: "run", projectId, runId: active.runId })}>查看執行中的測試</LinkButton></>}><p>一次只能跑一輪。</p></DecisionCard>
    : <DecisionCard title="用修改版開始新的一輪？" actions={<><LinkButton to={back}>取消</LinkButton><Button primary busy={busy} onClick={start}>開始測試</Button></>}>
        <ul><li>會送到 Claude API：專案簡介、人設、任務、測試畫面截圖與畫面上的文字。</li><li>測試與跑完後的分析都會使用 Claude。{COST}</li><li>共 {PEOPLE * check.tasks.length} 次，可隨時停止。</li></ul>
      </DecisionCard>;
  const key = failed?.code === "api_key_missing";
  return (
    <ProjectFrame page="change" state={state} aside={aside}>
      <PageHead title="重新測試" tag={<Tag tone="outline">{name}</Tag>} sub="另開新的一輪，舊報告會保留" />
      {error && <Failed title="無法確認能不能測" error={error} onRetry={reload} />}
      {key && <NoKeyNotice>開始測試需要金鑰。修改版不受影響。</NoKeyNotice>}
      {failed && !key && <Notice tone="warn" title={isUncertain(failed) ? "沒有收到結果，不確定是否已開始測試" : "沒有開始測試"} live="alert"><p>{failed.message}{isUncertain(failed) && "恢復後請先到專案總覽查看有沒有新的一輪，不要直接再按一次。"}</p></Notice>}
      {check && !check.canStart && <Notice tone="bad" title="這個修改版無法照原任務測試"><p>{PEOPLE} 位人設要做相同的任務，所以只要有一個任務找不到起始頁，或所有任務都無法執行，就不能開始。</p></Notice>}
      <Card title="每個任務能不能在預覽裡測">
        {!check ? !error && <Loading label="檢查各任務" /> : <>
          <table className="history">
            <thead><tr><th scope="col">任務</th><th scope="col">從哪一頁開始</th><th scope="col">檢查結果</th></tr></thead>
            <tbody>{check.tasks.map((t, i) => <tr key={t.taskId}><td>{i + 1}. {t.name}</td><td>{t.startPagePath ?? t.startUrl}</td><td>{TESTABLE[t.status]}{t.previewLimits.map((code) => <small key={code}>{limitLabel(code)}</small>)}</td></tr>)}</tbody>
          </table>
          <p className="footnote">由程式檢查，沒有使用 Claude。沒有列出限制，不代表一定能正常運作。</p>
        </>}
      </Card>
      {check && !check.canStart && <Card title="可以怎麼做"><ul className="bullets"><li>自行把修改版放到測試站，再用那個網址測試。改網址後，人設與任務都要重新確認。</li><li>不重新測試，直接到此結束。修改版仍可下載。</li></ul></Card>}
      {check?.canStart && <>
        <Notice tone="warn" title="預覽和正式網站不完全相同"><p>不能登入；連到外部服務的功能可能失敗。因此沒完成的項目會標示「需人工複核」，不會直接當成介面問題。</p></Notice>
        <Card title="這一輪的設定">
          <dl className="facts">
            <div><dt>沿用哪一輪</dt><dd>{formatTime(place.report.run.createdAt)} 的測試</dd></div>
            <div><dt>人設</dt><dd>第 {check.personaSetVersion} 版・{PEOPLE} 位，內容不變</dd></div>
            <div><dt>任務</dt><dd>第 {check.taskSpecVersion} 版・{check.tasks.length} 個，成功條件不變</dd></div>
            <div><dt>測試位置</dt><dd>由本工具提供的本機預覽，不能自行指定網址</dd></div>
            <div><dt>正式網站</dt><dd>這一輪不會連過去，避免測到舊版</dd></div>
            <div><dt>測試環境</dt><dd>全新的瀏覽器；不會告訴 AI 上次的結果或改了什麼</dd></div>
          </dl>
        </Card>
      </>}
    </ProjectFrame>
  );
}
