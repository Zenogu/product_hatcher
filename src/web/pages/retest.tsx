// 手動重新測試：修改版、網址不變、改用其他網址。線框 retest、retest-newurl、retest-revision*。只有按下「開始測試」才會開始。
import { useState } from "react";
import type { CreateRunRequest } from "../../shared/generated/api.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { isUncertain } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import type { ProjectState } from "../api/use-project.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { DecisionCard, QuietCard } from "../components/decision.tsx";
import { Choice } from "../components/field.tsx";
import { PageHead } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { COST, NoKeyNotice, ProjectFrame } from "../components/project.tsx";
import { Failed, Loading } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { activeRun } from "../flow.ts";
import { formatTime } from "../format.ts";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";
import { checkRevisionTest, createRun, listChanges } from "./change-api.ts";
import { limitLabel } from "./change-text.ts";

const PEOPLE = 6, URL_SAME = "url", URL_NEW = "new";
const TESTABLE = { ready: <Tag tone="ok" icon="check">沒發現限制</Tag>, limited: <Tag tone="warn" icon="warning">有限制</Tag>, cannot_run: <Tag tone="bad" icon="cross">不能測</Tag> };

type Props = {
  page: "report" | "change"; state: ProjectState; /** 上一輪；測正式網址時記為重測的依據 */ base: RunExport; back: string;
  /** 從某個修改版的對照頁進來時，先選那一版 */ from?: string;
};
export function Retest({ page, state, base, back, from }: Props) {
  const { projectId } = state, facts = state.facts!, changes = useApi(`changes:${projectId}`, (signal) => listChanges(projectId, signal)), { busy, error: failed, run, clear } = useAction();
  const [picked, setPicked] = useState<string | null>(null);
  const revisions = (changes.data?.items ?? []).flatMap((item) => item.revisions).filter((r) => r.status === "ready").sort((a, b) => b.revisionNumber - a.revisionNumber);
  const choice = picked ?? from ?? revisions[0]?.revisionId ?? URL_SAME, revisionId = [URL_SAME, URL_NEW].includes(choice) ? null : choice;
  const test = useApi(`test:${revisionId}`, async (signal) => (revisionId ? checkRevisionTest(revisionId, signal) : null)), check = revisionId ? test.data : null;
  const personas = facts.personas?.personaSet, spec = facts.tasks?.taskSpecification, active = activeRun(facts.runs), url = facts.project.url;
  const pick = (value: string) => { clear(); setPicked(value); };

  const start = (body: Pick<CreateRunRequest, "target" | "personaSetVersion" | "taskSpecVersion" | "baseRunId">) => void run(async () => {
    const { run: next } = await createRun({ ...body, projectId, limits: null });
    navigate(pathTo({ page: "run", projectId, runId: next.runId }));
  });
  const cancel = <LinkButton to={back}>取消</LinkButton>;
  const startCard = (title: string, count: number, body: Parameters<typeof start>[0]) => active
    ? <DecisionCard title="先處理執行中的測試" actions={<>{cancel}<LinkButton primary to={pathTo({ page: "run", projectId, runId: active.runId })}>查看執行中的測試</LinkButton></>}><p>一次只能跑一輪。</p></DecisionCard>
    : <DecisionCard title={title} actions={<>{cancel}<Button primary busy={busy} onClick={() => start(body)}>開始測試</Button></>}>
        <ul><li>會送到 Claude API：專案簡介、人設、任務、測試畫面截圖與畫面上的文字。</li><li>測試與跑完後的分析都會使用 Claude。{COST}</li><li>共 {PEOPLE * count} 次，可隨時停止。</li></ul>
      </DecisionCard>;

  const unconfirmed = personas?.status !== "confirmed" ? { page: "personas" as const, name: "人設" } : spec?.status !== "confirmed" ? { page: "tasks" as const, name: "任務" } : null;
  const ready = !changes.loading || changes.data !== null || changes.error !== null;
  const aside = !ready ? undefined
    : choice === URL_NEW ? <DecisionCard title="先修改網址？" actions={<><Button onClick={() => pick(URL_SAME)}>返回</Button><LinkButton primary to={pathTo({ page: "site", projectId })}>前往修改網址</LinkButton></>}><p>修改後依序確認人設、任務，再開始測試。</p></DecisionCard>
    : choice === URL_SAME ? unconfirmed || !personas || !spec
      ? <DecisionCard title={`先確認${unconfirmed?.name ?? "人設"}`} actions={<>{cancel}<LinkButton primary to={pathTo({ page: unconfirmed?.page ?? "personas", projectId })}>前往確認{unconfirmed?.name ?? "人設"}</LinkButton></>}><p>人設與任務都確認後，才能用這個網址重新測試。</p></DecisionCard>
      : startCard("開始新的一輪？", spec.tasks.length, { target: { kind: "project_url" }, personaSetVersion: personas.version, taskSpecVersion: spec.version, baseRunId: base.run.runId })
    : !check ? test.error ? <DecisionCard title="換一種方式？" actions={<LinkButton primary to={back}>返回上一頁</LinkButton>}><p>還不能確認這個修改版能不能測。也可以改選其他測試對象。</p></DecisionCard>
      : <QuietCard title="正在確認能不能測"><p>由程式檢查，不會使用 Claude。</p></QuietCard>
    : !check.canStart ? <DecisionCard title="換一種方式？" actions={<>{cancel}<Button primary onClick={() => pick(URL_NEW)}>改用其他網址</Button></>}><p>目前還沒有使用 Claude，也沒有建立新的一輪。</p></DecisionCard>
    : startCard("用修改版開始新的一輪？", check.tasks.length, { target: { kind: "revision", revisionId: check.revisionId }, personaSetVersion: check.personaSetVersion, taskSpecVersion: check.taskSpecVersion, baseRunId: check.baseRunId });

  const key = failed?.code === "api_key_missing", baseTime = check && (check.baseRunId === base.run.runId ? base.run.createdAt : facts.runs.find((r) => r.runId === check.baseRunId)?.createdAt);
  // 沒有人設或任務就沒有內容可以沿用，由右側說明。
  const settings = (needsConfirm: boolean) => personas && spec && (
    <Card title="這一輪的設定">
      <dl className="facts">
        <div><dt>人設</dt><dd>{needsConfirm ? `內容沿用第 ${personas.version} 版，需重新確認` : `沿用第 ${personas.version} 版`}・{PEOPLE} 位</dd></div>
        <div><dt>任務</dt><dd>{needsConfirm ? `內容沿用第 ${spec.version} 版，需重新確認` : `沿用第 ${spec.version} 版`}・{spec.tasks.length} 個</dd></div>
        <Fresh />
      </dl>
    </Card>
  );
  return (
    <ProjectFrame page={page} state={state} aside={aside}>
      <PageHead title="重新測試" sub="另開新的一輪，舊報告會保留" />
      {failed && !key && <Notice tone="warn" title={isUncertain(failed) ? "沒有收到結果，不確定是否已開始測試" : "沒有開始測試"} live="alert">
        <p>{failed.message}{isUncertain(failed) && "恢復後請先到專案總覽查看有沒有新的一輪，不要直接再按一次。"}</p>
        {failed.details.map((d, i) => <p key={i}>{d.message}</p>)}
        <Button small onClick={() => { clear(); state.reload(); test.reload(); }}>重新讀取</Button>
      </Notice>}
      {key && <NoKeyNotice>開始測試需要金鑰。已確認的內容與修改版不受影響。</NoKeyNotice>}
      {changes.error && <Failed title="讀不到修改版清單" error={changes.error} onRetry={changes.reload} />}
      <Card title="要測什麼">
        {!ready ? <Loading label="讀取修改版" /> : <Choice legend="測試對象" value={choice} onChange={pick} options={[
          ...revisions.map((r) => ({ value: r.revisionId, label: `修改版第 ${r.revisionNumber} 版`, description: "在這台電腦的預覽裡測，不必先上線；人設與任務不用重新確認" })),
          { value: URL_SAME, label: "網址不變", description: `仍是 ${url}` }, { value: URL_NEW, label: "改用其他網址", description: "例如測試站。改網址後，人設與任務都要重新確認" }]} />}
      </Card>
      {ready && choice === URL_SAME && <>
        <Notice tone="warn" title="本工具不會替你上線"><p>如果網站內容沒有更新，測到的仍是舊版。{revisions.length > 0 && "想直接測修改版，請選上方的修改版。"}</p></Notice>
        {settings(false)}
      </>}
      {ready && choice === URL_NEW && <>
        <Notice tone="warn" title="需要重新確認兩個步驟"><p>網址是測試設定的一部分。改變後要再確認人設與任務，才能從測試任務頁開始新的一輪。</p></Notice>
        {settings(true)}
      </>}
      {ready && revisionId && <>
        {test.error && <Failed title={test.error.code === "revision_not_ready" ? "這個修改版不能測試" : "無法確認能不能測"} error={test.error} onRetry={test.reload} />}
        {check && !check.canStart && <Notice tone="bad" title="這個修改版無法照原任務測試"><p>{PEOPLE} 位人設要做相同的任務，所以只要有一個任務找不到起始頁，或所有任務都無法執行，就不能開始。</p></Notice>}
        {(check || !test.error) && <Card title="每個任務能不能在預覽裡測">
          {!check ? <Loading label="檢查各任務" /> : <>
            <table className="history">
              <thead><tr><th scope="col">任務</th><th scope="col">從哪一頁開始</th><th scope="col">檢查結果</th></tr></thead>
              <tbody>{check.tasks.map((t, i) => <tr key={t.taskId}><td>{i + 1}. {t.name}</td><td>{t.startPagePath ?? t.startUrl}</td><td>{TESTABLE[t.status]}{t.previewLimits.map((code) => <small key={code}>{limitLabel(code)}</small>)}</td></tr>)}</tbody>
            </table>
            <p className="footnote">由程式檢查，沒有使用 Claude。沒有列出限制，不代表一定能正常運作。</p>
          </>}
        </Card>}
        {check && !check.canStart && <Card title="可以怎麼做"><ul className="bullets"><li>自行把修改版放到測試站，再選「改用其他網址」。</li><li>不重新測試。修改版仍可下載。</li></ul></Card>}
        {check?.canStart && <>
          <Notice tone="warn" title="預覽和正式網站不完全相同"><p>不能登入；連到外部服務的功能可能失敗。因此沒完成的項目會標示「需人工複核」，不會直接當成介面問題。</p></Notice>
          <Card title="這一輪的設定">
            <dl className="facts">
              <div><dt>沿用哪一輪</dt><dd>{baseTime ? `${formatTime(baseTime)} 的測試` : "產生這個修改版的那一輪"}</dd></div>
              <div><dt>人設</dt><dd>第 {check.personaSetVersion} 版・{PEOPLE} 位，內容不變</dd></div>
              <div><dt>任務</dt><dd>第 {check.taskSpecVersion} 版・{check.tasks.length} 個，成功條件不變</dd></div>
              <div><dt>測試位置</dt><dd>由本工具提供的本機預覽，不能自行指定網址</dd></div>
              <div><dt>正式網站</dt><dd>點連結不會前往，避免測到舊版；頁面若寫死正式網址的樣式、程式、圖片或資料，仍會從那裡讀取</dd></div>
              <Fresh />
            </dl>
          </Card>
        </>}
      </>}
    </ProjectFrame>
  );
}
const Fresh = () => <div><dt>測試環境</dt><dd>全新的瀏覽器；不會告訴 AI 上次的結果或改了什麼</dd></div>;
