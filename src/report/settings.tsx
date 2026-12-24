import type { Task } from "../shared/generated/run.schema.d.ts";
import { LEVEL, strategyText } from "./labels.ts";
import { localTime, Note, useReport } from "./parts.tsx";

const list = (items: string[], none: string) => (items.length ? items.join("；") : none);
const LOGIN = { not_required: "不需登入", logged_in: "要先登入", logged_out: "要先登出" };

export function Settings() {
  const { report } = useReport();
  const { run } = report.data, { project, personaSet, taskSpecification: spec, browser, model, target, limits } = run.snapshot;
  return (
    <>
      <Note icon="info" title="這是開始測試時保存的設定"><p>之後修改專案、人設或任務，都不會改變這份報告。</p></Note>
      <section className="card">
        <div className="bar"><h2>這一輪</h2></div>
        <dl className="kv">
          <dt>測試對象</dt><dd>{target.kind === "revision" ? `修改版第 ${target.revisionNumber} 版（本機預覽，入口頁 ${target.entryHtml}）` : "專案網址"}</dd>
          <dt>網址</dt><dd>{project.url}</dd>
          <dt>簡介</dt><dd>{project.summary}</dd>
          <dt>人設</dt><dd>第 {personaSet.version} 版・{personaSet.personas.length} 位</dd>
          <dt>任務</dt><dd>第 {spec.version} 版・{spec.tasks.length} 個</dd>
          <dt>瀏覽器</dt><dd>桌面視窗 {browser.viewport.width} × {browser.viewport.height}（Chromium {browser.browserVersion}）</dd>
          <dt>模型</dt><dd>{model.modelId}{model.verification === "candidate" && "・尚未完成實測"}</dd>
          <dt>提示版本</dt><dd>{Object.values(model.steps).map((s) => s.promptVersion).join("、")}</dd>
          <dt>AI 判斷次數上限</dt><dd>每個任務為操作上限 × {limits.modelTurnsPerAction} ＋ {limits.extraModelTurns}</dd>
          <dt>開始／結束</dt><dd>{localTime(run.startedAt)}／{localTime(run.endedAt)}</dd>
        </dl>
      </section>
      <section className="card">
        <div className="bar"><h2>人設</h2></div>
        <ol className="stack">
          {personaSet.personas.map((p, i) => (
            <li className="box persona" key={p.personaId}>
              <span className="av" aria-hidden="true">{i + 1}</span>
              <div className="stack t">
                <h3>{p.name}</h3>
                <p className="sm">目標：{p.goal}</p>
                <div className="row"><span className="tag">產品熟悉 {LEVEL[p.productFamiliarity]}</span><span className="tag">操作經驗 {LEVEL[p.operationExperience]}</span><span className="tag">探索耐心 {LEVEL[p.explorationPatience]}</span></div>
                <p className="sm">做事方式：{strategyText(p.strategy)}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
      {spec.tasks.map((t, i) => <TaskCard key={t.taskId} task={t} number={i + 1} />)}
    </>
  );
}

function TaskCard({ task: t, number }: { task: Task; number: number }) {
  const { report } = useReport();
  const s = t.startConditions;
  return (
    <section className="card">
      <div className="bar"><span className="num">{number}</span><h2>{t.name}</h2><span className="muted sm">{report.personas.length} 位都會做</span></div>
      <dl className="kv">
        <dt>任務目標</dt><dd>{t.goal}</dd>
        <dt>起始條件</dt><dd>從 {s.startUrl} 開始・{s.session === "fresh" ? "全新的瀏覽器" : "接續前一個任務"}・{LOGIN[s.login]}</dd>
        <dt>需要的資料</dt><dd>{list(s.requiredData, "不需特定資料")}</dd>
        {s.prerequisiteTaskIds.length > 0 && <><dt>要先完成</dt><dd>{s.prerequisiteTaskIds.map((id) => report.taskName.get(id)).join("、")}</dd></>}
        <dt>給 AI 用的資料</dt><dd>{list(t.availableData, "無")}</dd>
        <dt>成功條件</dt><dd>{t.successCriteria.map((c) => <div key={c.criterionId}>{c.description}{c.expected && `（${c.check === "url_contains" ? "網址包含" : "畫面文字"}「${c.expected}」）`}</div>)}</dd>
        <dt>操作上限</dt><dd>每位人設最多 {t.maxActions} 次</dd>
        <dt>提前停止</dt><dd>同一動作連續 {t.noProgressLimit} 次沒有進展</dd>
        <dt>操作範圍</dt><dd>{t.allowedScope.description}<div className="sm muted">{t.allowedScope.origins.join("、")}</div></dd>
        <dt>停止邊界</dt><dd>{list(t.stopBoundaries.map((b) => `${b.description}（遇到${b.blockedLabels.map((x) => `「${x}」`).join("、")}就停）`), "無")}</dd>
        <dt>缺少條件時</dt><dd>{t.missingConditionHandling}</dd>
      </dl>
    </section>
  );
}
