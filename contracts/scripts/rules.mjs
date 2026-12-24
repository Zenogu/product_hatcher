// JSON Schema 無法檢查的跨欄位、跨檔規則。每條規則有固定編號，錯誤範例以編號核對。
import * as d from "./derive.mjs";

const same = (a, b) => d.canonical(a) === d.canonical(b);
const dup = (xs) => xs.filter((x, i) => xs.indexOf(x) !== i);

export function collector() {
  const errors = [];
  return { errors, check: (ok, rule, message) => { if (!ok) errors.push({ rule, message }); } };
}

export function personaSetRules(set, { check }) {
  check(!dup(set.personas.map((p) => p.personaId)).length, "R01", "personaId 重複");
  check(!dup(set.personas.map((p) => d.canonical(p.strategyRules))).length, "R05", "兩位 Persona 的策略規則完全相同");
  if (set.confirmation) check(set.confirmation.contentSha256 === d.personaSetContentHash(set), "R02", "PersonaSet 確認後內容被改過");
}

export function taskSpecRules(spec, { check }) {
  check(!dup(spec.tasks.map((t) => t.taskId)).length, "R01", "taskId 重複");
  check(!dup(spec.tasks.flatMap((t) => t.successCriteria.map((c) => c.criterionId))).length, "R01", "criterionId 重複");
  spec.tasks.forEach((t, i) => {
    const earlier = spec.tasks.slice(0, i).map((x) => x.taskId);
    check(t.startConditions.prerequisiteTaskIds.every((id) => earlier.includes(id)), "R04", `${t.taskId} 的前置任務必須排在前面`);
    check(t.startConditions.session === "fresh" || i > 0, "R04", "第一個任務不能沿用工作階段");
    check(t.allowedScope.origins.includes(new URL(t.startConditions.startUrl).origin), "R04", `${t.taskId} 的起始頁不在允許來源內`);
  });
  if (spec.confirmation) check(spec.confirmation.contentSha256 === d.taskSpecContentHash(spec), "R02", "任務說明書確認後內容被改過");
}

export function runRules(run, c) {
  const { check } = c, { project, personaSet, taskSpecification: spec, limits } = run.snapshot;
  personaSetRules(personaSet, c);
  taskSpecRules(spec, c);
  check(run.snapshotSha256 === d.hashJson(run.snapshot), "R02", "Run 快照雜湊不符");
  check(project.projectId === run.projectId && personaSet.projectId === run.projectId && spec.projectId === run.projectId, "R03", "快照的 projectId 不一致");
  check(personaSet.projectVersion === project.version && spec.projectVersion === project.version, "R03", "Persona 或任務依據的 Project 版本已過期");
  check(spec.personaSetId === personaSet.personaSetId && spec.personaSetVersion === personaSet.version, "R03", "任務說明書依據的 PersonaSet 版本不符");
  if (personaSet.confirmation && spec.confirmation) {
    check(personaSet.confirmation.confirmedAt <= spec.createdAt, "R03", "任務說明書必須在 Persona 確認後才產生");
    check(spec.confirmation.confirmedAt <= run.createdAt, "R03", "Run 必須在任務說明書確認後才建立");
  }
  const creds = project.accessConditions.map((x) => x.credentialRef);
  for (const t of spec.tasks) {
    check(!t.startConditions.credentialRef || creds.includes(t.startConditions.credentialRef), "R04", `${t.taskId} 引用未登錄的帳號代號`);
    check(limits.maxModelTurnsPerAttempt >= t.maxActions, "R04", `${t.taskId} 的操作上限大於模型回合上限，永遠用不完`);
  }
}

export function bundleRules(b, c, resourceReader) {
  const { check } = c, { run, attempts, actions, evidence, analysis } = b;
  const { personaSet, taskSpecification: spec, limits } = run.snapshot;
  runRules(run, c);
  for (const [name, ids] of Object.entries({ attemptId: attempts.map((a) => a.attemptId), actionId: actions.map((a) => a.actionId), evidenceId: evidence.map((e) => e.evidenceId), issueId: analysis.issues.map((i) => i.issueId), observationId: analysis.observations.map((o) => o.observationId) }))
    check(!dup(ids).length, "R01", `${name} 重複`);

  const attemptById = new Map(attempts.map((a) => [a.attemptId, a]));
  const evidenceById = new Map(evidence.map((e) => [e.evidenceId, e]));
  const actionById = new Map(actions.map((a) => [a.actionId, a]));
  const taskById = new Map(spec.tasks.map((t) => [t.taskId, t]));

  const expected = personaSet.personas.flatMap((p) => spec.tasks.map((t) => `${p.personaId}/${t.taskId}`));
  const actual = [...attempts].sort((x, y) => x.order - y.order).map((a) => `${a.personaId}/${a.taskId}`);
  check(same(expected, actual) && attempts.every((a) => a.order <= expected.length), "R06", "attempt 必須涵蓋每位 Persona × 每個任務，且依序排列");

  for (const x of [...attempts, ...actions, ...evidence, analysis]) check(x.runId === run.runId, "R08", "runId 不一致");
  for (const x of [...actions, ...evidence]) {
    const a = attemptById.get(x.attemptId);
    check(a && a.personaId === x.personaId && a.taskId === x.taskId, "R08", `${x.actionId ?? x.evidenceId} 的 attempt／Persona／任務對不上`);
  }
  const ownEvidence = (ids, attemptIds, who) => ids.forEach((id) =>
    check(attemptIds.includes(evidenceById.get(id)?.attemptId), "R08", `${who} 引用的 ${id} 不存在或不屬於該 attempt`));

  for (const e of evidence) {
    check(e.stateKeySha256 === d.stateKeyHash(e) && e.screenGroupId === d.screenGroupId(e.stateKeySha256), "R09", `${e.evidenceId} 的畫面分組鍵不正確`);
  }

  for (const a of attempts) {
    const task = taskById.get(a.taskId), who = a.attemptId;
    if (!task) continue;
    ownEvidence(a.startConditionCheck.evidenceIds, [who], who);
    for (const phase of ["preparation", "task"]) {
      const list = actions.filter((x) => x.attemptId === who && x.phase === phase).sort((x, y) => x.sequence - y.sequence);
      const count = phase === "task" ? a.actionCount : a.preparationActionCount;
      const max = phase === "task" ? task.maxActions : limits.maxPreparationActions;
      check(count === list.length && list.every((x, i) => x.sequence === i + 1), "R07", `${who} 的 ${phase} 操作數或順序與事件不符`);
      check(list.length <= max, "R07", `${who} 的 ${phase} 操作超過上限`);
      let prev = null;
      list.forEach((x, i) => {
        ownEvidence([x.beforeEvidenceId, x.afterEvidenceId].filter(Boolean), [who], x.actionId);
        const before = evidenceById.get(x.beforeEvidenceId), after = evidenceById.get(x.afterEvidenceId);
        if (before) {
          check(x.sameActionKey === d.sameActionKey(x, before), "R10", `${x.actionId} 的 sameActionKey 不正確`);
          if (x.click) check(x.click.screenGroupId === before.screenGroupId && same(x.click.scroll, before.scroll) && same(x.click.viewport, before.viewport) && same(x.click.image, before.image), "R09", `${x.actionId} 的點擊與操作前畫面不一致`);
          if (after) check(x.stateChanged === (before.progressSha256 !== after.progressSha256), "R10", `${x.actionId} 的 stateChanged 與前後畫面不符`);
        }
        check(x.noProgressStreak === d.nextStreak(prev, x), "R10", `${x.actionId} 的 noProgressStreak 不正確`);
        if (phase === "task") check(x.noProgressStreak < task.noProgressLimit || i === list.length - 1, "R10", `${who} 達到無進展上限後仍繼續操作`);
        if (run.stopRequestedAt) check(x.startedAt <= run.stopRequestedAt, "R18", `${x.actionId} 在停止請求之後才開始`);
        prev = x;
      });
      if (phase === "task" && a.scheduleStatus === "finished") {
        const last = list.at(-1);
        if (a.outcomeReason === "no_progress_limit_reached") check(last?.noProgressStreak === task.noProgressLimit, "R10", `${who} 沒有達到無進展上限`);
        if (a.outcomeReason === "action_limit_reached") check(list.length === task.maxActions, "R07", `${who} 沒有達到操作上限`);
        if (a.outcomeReason === "stop_boundary_reached") check(last?.error?.code === "stop_boundary", "R07", `${who} 沒有停止邊界的紀錄`);
      }
    }
    check(a.modelTurnCount <= limits.maxModelTurnsPerAttempt, "R07", `${who} 的模型回合超過上限`);
    if (a.outcomeReason === "model_turn_limit_reached") check(a.modelTurnCount === limits.maxModelTurnsPerAttempt, "R07", `${who} 沒有達到模型回合上限`);
    if (a.startedAt && a.endedAt) check(a.startedAt <= a.endedAt, "R18", `${who} 結束早於開始`);
    if (run.stopRequestedAt && a.startedAt) check(a.startedAt <= run.stopRequestedAt, "R18", `${who} 在停止請求之後才開始`);

    if (a.judgment) {
      const list = a.judgment.criteria;
      check(same(list.map((x) => x.criterionId), task.successCriteria.map((x) => x.criterionId)), "R11", `${who} 的判定條件與任務不符`);
      list.forEach((x) => ownEvidence(x.evidenceIds, [who], who));
      const allMet = list.every((x) => x.verdict === "met");
      check(allMet === (a.outcome === "completed") || a.outcome === "blocked_precondition" || a.outcome === "execution_error", "R11", `${who} 的結果與成功條件判定矛盾`);
      if (a.outcomeReason === "success_unverified") check(list.some((x) => x.verdict === "uncertain") && !list.some((x) => x.verdict === "not_met"), "R11", `${who} 的 success_unverified 沒有依據`);
    }
    const failedPrereq = task.startConditions.prerequisiteTaskIds.some((id) => attempts.find((x) => x.personaId === a.personaId && x.taskId === id)?.outcome !== "completed");
    if (a.scheduleStatus === "finished") check(failedPrereq === (a.outcomeReason === "prerequisite_task_not_completed"), "R17", `${who} 的前置任務處理不正確`);
  }

  const count = (s) => attempts.filter((a) => a.scheduleStatus === s).length;
  check(b.completeness === (count("interrupted") + count("not_run") ? "partial" : "full"), "R14", "completeness 與排程狀態不符");
  if (run.status === "completed") check(count("finished") === attempts.length, "R14", "Run 標為 completed 但仍有未完成排程");
  check(count("interrupted") <= 1, "R14", "依序執行時最多只能有一個 interrupted");
  check(run.analysisStatus === analysis.status, "R14", "Run 與 Analysis 的分析狀態不一致");

  for (const i of analysis.issues) {
    const hit = i.affectedAttemptIds.map((id) => attemptById.get(id)).filter(Boolean);
    check(hit.length === i.affectedAttemptIds.length, "R08", `${i.issueId} 引用不存在的 attempt`);
    ownEvidence(i.evidenceIds, i.affectedAttemptIds, i.issueId);
    i.reproductionSteps.forEach((s) => check(i.affectedAttemptIds.includes(actionById.get(s.actionId)?.attemptId), "R08", `${i.issueId} 的重現步驟引用不存在或不相關的操作`));
    const need = i.severity === "blocker" ? "not_completed" : "completed";
    check(hit.some((a) => a.outcome === need), "R12", `${i.issueId} 的等級 ${i.severity} 需要至少一個 ${need} 的 attempt`);
    check(hit.every((a) => ["completed", "not_completed"].includes(a.outcome)), "R12", `${i.issueId} 把條件不足、執行錯誤或中斷列為介面問題`);
  }
  for (const o of analysis.observations) {
    check(o.relatedAttemptIds.every((id) => attemptById.has(id)), "R08", `${o.observationId} 引用不存在的 attempt`);
    o.evidenceIds.forEach((id) => check(evidenceById.has(id), "R08", `${o.observationId} 引用不存在的證據`));
  }

  check(b.chart.filter.personaIds.length === 6 && b.chart.filter.taskIds.length === spec.tasks.length && same(b.chart, d.chartData(b, b.chart.filter)), "R13", "圖表統計與事件重新計算的結果不同");

  const res = new Map(b.resources.map((r) => [r.path, r]));
  for (const e of evidence) {
    const r = res.get(e.resourcePath);
    check(r && r.sha256 === e.sha256 && r.byteLength === e.byteLength, "R15", `${e.evidenceId} 的資源未列入匯出或雜湊不符`);
  }
  if (resourceReader) for (const r of b.resources) {
    const data = resourceReader(r.path);
    check(data && data.length === r.byteLength && d.sha256(data) === r.sha256, "R15", `${r.path} 檔案不存在或內容不符`);
    if (data && r.path.endsWith(".png")) check(data.readUInt32BE(16) === 1280 && data.readUInt32BE(20) === 800, "R15", `${r.path} 的實際尺寸不是 1280×800`);
  }
  secretRules(b, c);
}

// 金鑰外觀與測試標記。產品匯出時另須以本機機密保存區的實際值比對。
export function secretRules(value, { check }) {
  check(!/sk-ant-[A-Za-z0-9_-]{8,}|TEST-SECRET-/.test(JSON.stringify(value)), "R16", "內容含有金鑰或測試機密標記");
}

export function changeRules({ source, plan, revision, analysis }, c) {
  const { check } = c, files = new Map(source.manifest.map((f) => [f.path, f]));
  check(source.manifestSha256 === d.hashJson(source.manifest), "R19", "來源清單雜湊不符");
  check(files.has(source.entryHtml), "R19", "入口 HTML 不在來源清單內");
  check(same([...files.keys()], [...files.keys()].sort()), "R19", "來源清單未依路徑排序");
  check(plan.sourceId === source.sourceId && plan.sourceManifestSha256 === source.manifestSha256, "R19", "計畫依據的來源版本不符，須重新確認");
  check(plan.analysisSha256 === d.analysisHash(analysis) && plan.runId === analysis.runId && source.runId === analysis.runId, "R19", "計畫依據的報告版本不符，須重新確認");
  check(!dup(plan.items.map((i) => i.planItemId)).length, "R01", "planItemId 重複");
  for (const i of plan.items) {
    check(i.issueIds.every((id) => analysis.issues.some((x) => x.issueId === id)), "R19", `${i.planItemId} 引用不存在的問題`);
    check(i.files.every((f) => files.has(f)), "R19", `${i.planItemId} 指向來源清單以外的檔案`);
  }
  if (plan.confirmation) check(plan.confirmation.contentSha256 === d.planContentHash(plan), "R02", "修改計畫確認後內容被改過");
  if (!revision) return;
  check(plan.status === "confirmed" && revision.planId === plan.planId && revision.planVersion === plan.version && revision.sourceId === source.sourceId, "R20", "修改副本必須來自已確認的同版計畫");
  check(revision.originalManifestSha256Before === source.manifestSha256 && (revision.status !== "ready" || revision.originalManifestSha256After === source.manifestSha256), "R20", "原始檔案在修改期間改變");
  check(revision.status !== "ready" || new Set(revision.checks.map((x) => x.name)).size === 5, "R20", "五項基本檢查沒有全部執行");
  check(revision.previewEntry === source.entryHtml, "R20", "預覽入口與來源入口不同");
  for (const f of revision.files) {
    const allowed = plan.items.filter((i) => i.included && i.files.includes(f.path)).map((i) => i.planItemId);
    check(f.planItemIds.every((id) => allowed.includes(id)), "R20", `${f.path} 超出已確認範圍`);
    check(files.get(f.path)?.sha256 === f.beforeSha256 && f.beforeSha256 !== f.afterSha256, "R20", `${f.path} 的修改前後雜湊不正確`);
  }
}

export function eventRules(events, { check }) {
  check(events.every((e, i) => e.eventSeq === i + 1), "R21", "eventSeq 必須從 1 連續遞增");
  check(new Set(events.map((e) => e.runId)).size === 1, "R21", "事件混入其他 Run");
  const totals = events.filter((e) => e.type === "progress.updated").map((e) => Object.values(e.data.counts).reduce((x, y) => x + y, 0));
  check(totals.every((t) => t === totals[0] && t >= 18), "R21", "進度數量總和前後不一致");
  const statuses = events.filter((e) => e.type === "run.status_changed").map((e) => e.data.status);
  const next = { pending: ["running", "stopped", "failed"], running: ["stopping", "completed", "failed"], stopping: ["stopped", "failed"], stopped: [], completed: [], failed: [] };
  check(statuses.every((s, i) => i === 0 || next[statuses[i - 1]].includes(s)), "R21", "Run 狀態轉換不合法");
}
