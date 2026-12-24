// JSON Schema 無法檢查的跨欄位、跨檔規則。每條規則有固定編號，錯誤範例以編號核對。
import { readFileSync } from "node:fs";
import * as d from "./derive.mjs";

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
export const strategyCatalog = load("../catalog/persona-strategy.v1.json");
const common = load("../schemas/common.schema.json").$defs;
export const reasons = { blocked: common.blockedReason.enum, error: common.executionErrorReason.enum };

const same = (a, b) => d.canonical(a) === d.canonical(b);
const dup = (xs) => xs.filter((x, i) => xs.indexOf(x) !== i);

export function collector() {
  const errors = [];
  return { errors, check: (ok, rule, message) => { if (!ok) errors.push({ rule, message }); } };
}

export function personaSetRules(set, { check }) {
  check(!dup(set.personas.map((p) => p.personaId)).length, "R01", "personaId 重複");
  if (set.status !== "draft") for (const problem of d.diversityProblems(set.personas.map((p) => p.strategy), strategyCatalog)) check(false, "R05", problem);
  if (set.confirmation) check(set.confirmation.contentSha256 === d.personaSetContentHash(set), "R02", "PersonaSet 確認後內容被改過");
}

export function projectRules(project, { check }) {
  check(!d.isProductAddress(project.url), "R23", "專案網址不可指向本產品自己的位址");
}

export function taskSpecRules(spec, { check }) {
  const lacking = spec.tasks.filter((t) => t.startConditions.login === "logged_in" && !t.startConditions.credentialRef).map((t) => t.taskId).sort();
  const flagged = spec.reviewItems.filter((x) => x.kind === "missing_credential");
  check(same(lacking, flagged.map((x) => x.taskId).sort()) && flagged.every((x) => x.source === "program"), "R25", "需要登入但沒有選帳號的任務，必須恰好各有一筆 missing_credential 提醒");
  for (const t of spec.tasks) check(![t.startConditions.startUrl, ...t.allowedScope.origins].some(d.isProductAddress), "R23", `${t.taskId} 指向本產品自己的位址`);
  check(!dup(spec.tasks.map((t) => t.taskId)).length, "R01", "taskId 重複");
  check(!dup(spec.tasks.flatMap((t) => t.successCriteria.map((c) => c.criterionId))).length, "R01", "criterionId 重複");
  check(!dup(spec.reviewItems.map((x) => x.reviewItemId)).length, "R01", "reviewItemId 重複");
  for (const x of spec.reviewItems) check(spec.tasks.some((t) => t.taskId === x.taskId), "R04", `${x.reviewItemId} 指向不存在的任務`);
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
  const { target } = run.snapshot;
  projectRules(project, c);
  personaSetRules(personaSet, c);
  taskSpecRules(spec, c);
  if (target.kind === "revision") {
    check(run.comparison?.changedSettings.includes("test_target"), "R22", "測修改版時必須記錄沿用哪一輪，並標示測試對象不同");
    check(!run.comparison?.changedSettings.some((x) => ["project_url", "project_summary", "access_conditions", "personas", "tasks", "limits"].includes(x)), "R22", "測修改版必須沿用原設定");
  }
  check(run.snapshotSha256 === d.hashJson(run.snapshot), "R02", "Run 快照雜湊不符");
  check(project.projectId === run.projectId && personaSet.projectId === run.projectId && spec.projectId === run.projectId, "R03", "快照的 projectId 不一致");
  check(personaSet.projectVersion === project.version && spec.projectVersion === project.version, "R03", "Persona 或任務依據的 Project 版本已過期");
  check(spec.personaSetId === personaSet.personaSetId && spec.personaSetVersion === personaSet.version, "R03", "任務說明書依據的 PersonaSet 版本不符");
  if (personaSet.confirmation && spec.confirmation) {
    check(personaSet.confirmation.confirmedAt <= spec.createdAt, "R03", "任務說明書必須在 Persona 確認後才產生");
    check(spec.confirmation.confirmedAt <= run.createdAt, "R03", "Run 必須在任務說明書確認後才建立");
  }
  check(limits.idleReminderAfterTurns < limits.maxConsecutiveIdleTurns, "R04", "空轉提醒必須早於空轉上限");
  for (const [id, s] of Object.entries(run.snapshot.model.steps)) check(s.promptVersion.startsWith(`${id}-`), "R03", `${id} 記錄了別的提示版本`);
  check(personaSet.promptVersion.startsWith("persona-generation-") && spec.promptVersion.startsWith("task-specification-"), "R03", "Persona 或任務記錄了別的提示版本");
  const creds = project.accessConditions.map((x) => x.credentialRef);
  for (const t of spec.tasks) {
    check(!t.startConditions.credentialRef || creds.includes(t.startConditions.credentialRef), "R04", `${t.taskId} 引用未登錄的帳號代號`);
  }
}

export function bundleRules(b, c, resourceReader) {
  const { check } = c, { run, attempts, actions, evidence, analysis } = b;
  const { personaSet, taskSpecification: spec, limits } = run.snapshot;
  runRules(run, c);
  for (const [name, ids] of Object.entries({ attemptId: attempts.map((a) => a.attemptId), actionId: actions.map((a) => a.actionId), evidenceId: evidence.map((e) => e.evidenceId), issueId: analysis.issues.map((i) => i.issueId), observationId: analysis.observations.map((o) => o.observationId) }))
    check(!dup(ids).length, "R01", `${name} 重複`);

  const { target, project } = run.snapshot;
  for (const a of attempts) check(target.kind === "revision" || !a.previewLimits.length, "R22", `${a.attemptId} 不是測修改版，不應有預覽限制`);
  for (const e of evidence) {
    const t = spec.tasks.find((x) => x.taskId === e.taskId);
    if (target.kind === "revision" && t) check(d.effectiveOrigins(t.allowedScope.origins, target, project.url).includes(new URL(e.url).origin), "R23", `${e.evidenceId} 測修改版時開到了其他來源`);
    else check(!d.isProductAddress(e.url), "R23", `${e.evidenceId} 開到本產品自己的位址`);
  }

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
      const trail = d.replayProgress(d.progressSteps(list, evidenceById));
      list.forEach((x, i) => {
        ownEvidence([x.beforeEvidenceId, x.afterEvidenceId].filter(Boolean), [who], x.actionId);
        const before = evidenceById.get(x.beforeEvidenceId), after = evidenceById.get(x.afterEvidenceId);
        if (before) {
          check(x.sameActionKey === d.sameActionKey(x, before), "R10", `${x.actionId} 的 sameActionKey 不正確`);
          if (x.click) check(x.click.screenGroupId === before.screenGroupId && same(x.click.scroll, before.scroll) && same(x.click.viewport, before.viewport) && same(x.click.image, before.image), "R09", `${x.actionId} 的點擊與操作前畫面不一致`);
          check(x.stateChanged === (after && x.settled ? before.progressSha256 !== after.progressSha256 : null), "R10", `${x.actionId} 的 stateChanged 與前後畫面不符`);
        }
        check(x.progressResult === trail[i].progressResult, "R10", `${x.actionId} 的 progressResult 不正確`);
        check(x.noProgressStreak === trail[i].noProgressStreak, "R10", `${x.actionId} 的 noProgressStreak 不正確`);
        if (phase === "task") check(x.noProgressStreak < task.noProgressLimit || i === list.length - 1, "R10", `${who} 達到無進展上限後仍繼續操作`);
        if (run.stopRequestedAt) check(x.startedAt <= run.stopRequestedAt, "R18", `${x.actionId} 在停止請求之後才開始`);
      });
      if (phase === "task") check(a.deadEndCount === d.deadEndCount(list, evidenceById), "R10", `${who} 的 deadEndCount 不正確`);
      if (phase === "task" && a.scheduleStatus === "finished") {
        const last = list.at(-1);
        if (a.stopReason === "no_progress_limit_reached") check(last?.noProgressStreak === task.noProgressLimit, "R10", `${who} 沒有達到無進展上限`);
        if (a.stopReason === "action_limit_reached") check(list.length === task.maxActions, "R07", `${who} 沒有達到操作上限`);
        if (a.stopReason === "stop_boundary_reached") check(last?.error?.code === "stop_boundary", "R07", `${who} 沒有停止邊界的紀錄`);
      }
    }
    const turnLimit = d.maxModelTurns(task, limits);
    check(a.modelTurnCount <= turnLimit, "R07", `${who} 的模型回合超過上限`);
    if (a.stopReason === "model_turn_limit_reached") check(a.modelTurnCount === turnLimit, "R07", `${who} 沒有達到模型回合上限`);
    if (a.startedAt && a.endedAt) check(a.startedAt <= a.endedAt, "R18", `${who} 結束早於開始`);
    if (run.stopRequestedAt && a.startedAt) check(a.startedAt <= run.stopRequestedAt, "R18", `${who} 在停止請求之後才開始`);

    if (a.judgment) {
      const list = a.judgment.criteria;
      check(same(list.map((x) => x.criterionId), task.successCriteria.map((x) => x.criterionId)), "R11", `${who} 的判定條件與任務不符`);
      list.forEach((x) => ownEvidence(x.evidenceIds, [who], who));
      ownEvidence(a.judgment.blockedEvidenceIds, [who], who);
      const own = evidence.filter((e) => e.attemptId === who && e.phase === "task");
      list.forEach((x, i) => {
        const { check: kind, expected } = task.successCriteria[i] ?? {}, cited = x.evidenceIds.map((id) => own.find((e) => e.evidenceId === id));
        check(x.judgedBy === (kind === "semantic" ? "model" : "executor"), "R11", `${x.criterionId} 的判定者不正確`);
        const hit = { visible_text: (e) => d.quoteFound(expected, [e]), url_contains: (e) => d.siteUrl(e.url, target, project.url).includes(expected) }[kind];
        if (hit) check((x.verdict === "met") === own.some(hit), "R11", `${x.criterionId} 與保存的畫面重新檢查結果不同`);
        if (x.quote && cited.every(Boolean)) check(d.quoteFound(x.quote, cited), "R11", `${x.criterionId} 引用的文字不在所引證據中`);
      });
    }
    const giveUpAfter = personaSet.personas.find((p) => p.personaId === a.personaId)?.strategy.giveUpAfter;
    if (a.scheduleStatus === "finished") {
      const want = d.deriveOutcome({ ...a, judgmentError: a.outcomeReason }, reasons);
      check(want && want.outcome === a.outcome && want.outcomeReason === a.outcomeReason, "R11", `${who} 的結果與停止原因、成功條件判定矛盾`);
      if (a.judgmentStatus === "failed") check(a.outcomeReason.startsWith("model_"), "R11", `${who} 的判定失敗原因必須是模型錯誤`);
      if (want?.outcome === a.outcome && (a.outcome !== "not_completed" || a.judgment)) {
        const flags = a.reviewReasons.filter((x) => x !== "citation_check_failed");
        check(same([...flags].sort(), d.deriveReviewReasons(a, giveUpAfter).sort()), "R11", `${who} 的 reviewReasons 不正確`);
      }
      const claim = { persona_claimed_completed: "completed", persona_gave_up: "gave_up", persona_reported_blocked: "blocked" }[a.stopReason] ?? null;
      check((a.personaReport?.claim ?? null) === claim, "R11", `${who} 的停止原因與 Persona 回報不符`);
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
    const related = i.relatedActionIds.map((id) => actionById.get(id));
    check(related.every((x) => x && i.affectedAttemptIds.includes(x.attemptId)), "R08", `${i.issueId} 歸因的操作不存在或不屬於受影響的 attempt`);
    const inAttempt = (a) => related.filter((x) => x?.attemptId === a.attemptId);
    if (i.severity === "blocker") check(hit.some((a) => a.outcome === "not_completed" && !a.reviewReasons.length && inAttempt(a).length), "R12", `${i.issueId} 列為阻斷，需要至少一個不需複查的 not_completed 任務`);
    else {
      const levels = hit.filter((a) => a.outcome === "completed").map((a) => d.frictionLevel(d.friction(inAttempt(a), actions.filter((x) => x.attemptId === a.attemptId && x.phase === "task").sort((x, y) => x.sequence - y.sequence), evidenceById)));
      check(i.severity === (levels.includes("major") ? "major" : levels.includes("minor") ? "minor" : null), "R12", `${i.issueId} 的等級 ${i.severity} 與依操作計算的結果不同`);
    }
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

// base：以先前副本再次修改時的 { revision, manifest }；第一次修改為 null。read：讀取副本截圖，可省略。
export function changeRules({ source, plan, revision, analysis, run, base = null }, c, read) {
  const { check } = c, manifest = base ? base.manifest : source.manifest, files = new Map(manifest.map((f) => [f.path, f])), recorded = base ? base.revision.copyManifestSha256 : source.manifestSha256;
  check(source.manifestSha256 === d.hashJson(source.manifest), "R19", "來源清單雜湊不符");
  check(files.has(source.entryHtml), "R19", "入口 HTML 不在來源清單內");
  check(same(source.manifest.map((f) => f.path), source.manifest.map((f) => f.path).sort()), "R19", "來源清單未依路徑排序");
  check(plan.sourceId === source.sourceId && plan.baseRevisionId === (base?.revision.revisionId ?? null) && plan.baseManifestSha256 === recorded, "R19", "計畫依據的檔案版本不符，須重新確認");
  check(plan.analysisSha256 === d.analysisHash(analysis) && plan.runId === analysis.runId && (base || source.runId === analysis.runId), "R19", "計畫依據的報告版本不符，須重新確認");
  // 報告與基礎版本必須配對：測修改版的報告只能改那個修改版；測原網址的報告只能改原始檔，或由它產生的修改版。
  const { target } = run.snapshot;
  check(target.kind === "revision" ? plan.baseRevisionId === target.revisionId : !base || base.revision.runId === plan.runId, "R19", "報告測的版本與要修改的版本不是同一個");
  if (base) check(base.revision.status === "ready" && base.revision.copyManifestSha256 === d.hashJson(base.manifest), "R19", "基礎修改版尚未就緒或內容被改過");
  check(base?.revision.runId !== plan.runId || plan.adjustment !== null, "R19", "沒有新報告時，再次修改必須寫明想調整什麼");
  check(!dup(plan.items.map((i) => i.planItemId)).length, "R01", "planItemId 重複");
  for (const i of plan.items) {
    check(i.issueIds.every((id) => analysis.issues.some((x) => x.issueId === id)), "R19", `${i.planItemId} 引用不存在的問題`);
    check(i.files.every((f) => files.has(f)), "R19", `${i.planItemId} 指向來源清單以外的檔案`);
  }
  const planned = plan.items.flatMap((i) => i.issueIds), skipped = plan.notPlanned.map((x) => x.issueId);
  check(analysis.issues.every((x) => planned.includes(x.issueId) !== skipped.includes(x.issueId)) && skipped.every((id) => analysis.issues.some((x) => x.issueId === id)), "R19", "每個問題都必須恰好列在修改項目或 notPlanned 其中之一");
  if (plan.confirmation) check(plan.confirmation.contentSha256 === d.planContentHash(plan), "R02", "修改計畫確認後內容被改過");
  if (!revision) return;
  check(plan.status === "confirmed" && revision.planId === plan.planId && revision.planVersion === plan.version && revision.sourceId === source.sourceId && revision.runId === plan.runId && revision.projectId === run.projectId && revision.baseRevisionId === (base?.revision.revisionId ?? null), "R20", "修改副本必須來自已確認的同版計畫");
  check(revision.workingCopyPath === `revisions/${revision.revisionId}/copy` && revision.revisionId !== base?.revision.revisionId && (!base || revision.revisionNumber > base.revision.revisionNumber), "R20", "每次修改都必須使用自己的新副本與新編號");
  check((base || revision.originalManifestSha256Before === source.manifestSha256) && (revision.status !== "ready" || revision.originalManifestSha256After === revision.originalManifestSha256Before), "R20", "使用者的原始檔在修改期間改變");
  check(revision.baseManifestSha256Before === recorded && (revision.status !== "ready" || revision.baseManifestSha256After === revision.baseManifestSha256Before), "R20", "基礎版本在修改期間改變");
  check(revision.status !== "ready" || revision.copyManifestSha256 === d.hashJson(d.applyFiles(manifest, revision.files)), "R20", "副本雜湊與列出的改動不符");
  check(revision.status !== "ready" || new Set(revision.checks.map((x) => x.name)).size === 5, "R20", "五項基本檢查沒有全部執行");
  check(revision.previewEntry === source.entryHtml, "R20", "預覽入口與來源入口不同");
  for (const f of revision.files) {
    const allowed = plan.items.filter((i) => i.included && i.files.includes(f.path)).map((i) => i.planItemId);
    check(f.planItemIds.every((id) => allowed.includes(id)), "R20", `${f.path} 超出已確認範圍`);
    check(files.get(f.path)?.sha256 === f.beforeSha256 && f.beforeSha256 !== f.afterSha256, "R20", `${f.path} 的修改前後雜湊不正確`);
  }
  const pages = revision.pageComparisons, applied = plan.items.filter((i) => i.included).map((i) => i.planItemId);
  check(!dup(pages.map((x) => x.comparisonId)).length && !dup([...pages.map((x) => x.pagePath), ...revision.omittedPages]).length, "R01", "對照頁重複");
  if (pages.length) check(pages[0].role === "entry" && pages[0].pagePath === revision.previewEntry && pages.slice(1).every((x) => x.role === "affected" && x.planItemIds.length), "R24", "對照必須先列入口頁，其餘只列受影響的頁面");
  check(!revision.omittedPages.length || pages.length === 8, "R24", "未達上限時不可略過受影響的頁面");
  check([...pages.map((x) => x.pagePath), ...revision.omittedPages].every((p) => files.has(p)), "R24", "對照頁不在副本內");
  for (const x of pages) {
    check(x.planItemIds.every((id) => applied.includes(id)), "R24", `${x.comparisonId} 對應到沒有套用的修改項目`);
    if (x.visualChange !== "not_comparable") check((x.before.sha256 === x.after.sha256) === (x.visualChange === "same"), "R24", `${x.comparisonId} 的有無差異與截圖不符`);
    for (const side of ["before", "after"]) if (x[side].status === "captured") {
      check(x[side].resourcePath === `captures/${x.comparisonId}-${side}.png`, "R24", `${x.comparisonId} 的截圖放錯位置`);
      const data = read?.(x[side].resourcePath);
      if (read) check(data && data.length === x[side].byteLength && d.sha256(data) === x[side].sha256 && data.readUInt32BE(16) === x.viewport.width && data.readUInt32BE(20) === x.viewport.height, "R24", `${x.comparisonId} 的截圖不存在、內容不符或尺寸不對`);
    }
  }
}

// 測修改版的 Run 必須沿用上一輪的設定，並指向同一個就緒的副本。
export function revisedRunRules(run, baseRun, revision, { check }) {
  const { target, ...now } = run.snapshot, before = baseRun.snapshot;
  check(run.comparison?.baseRunId === baseRun.runId && revision.runId === baseRun.runId, "R22", "沿用設定的那一輪與修改版的來源不同");
  for (const k of ["project", "personaSet", "taskSpecification", "limits"]) check(same(now[k], before[k]), "R22", `測修改版時 ${k} 與上一輪不同`);
  check(revision.status === "ready" && target.revisionId === revision.revisionId && target.revisionNumber === revision.revisionNumber && target.copyManifestSha256 === revision.copyManifestSha256 && target.entryHtml === revision.previewEntry, "R22", "測試對象與修改版不符");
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
