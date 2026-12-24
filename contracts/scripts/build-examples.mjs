// 產生互相一致的正確範例。內容全部是虛構示意，不是真實測試結果。
// 產出固定（不含隨機值與目前時間），重跑後 git diff 應為空。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import * as d from "./derive.mjs";
import { reasons } from "./rules.mjs";

const OUT = new URL("../examples/valid/", import.meta.url);
rmSync(OUT, { recursive: true, force: true });
const save = (name, value) => { const u = new URL(name, OUT); mkdirSync(new URL(".", u), { recursive: true }); writeFileSync(u, Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2) + "\n"); };
const V = "1.2.0", TOOLS = "1.1.0", ORIGIN = "http://127.0.0.1:4173";
const time = (sec) => new Date(Date.UTC(2026, 11, 24, 2, 0, 0) + sec * 1000).toISOString().replace(".000Z", "Z");
const viewport = { width: 1280, height: 800, deviceScaleFactor: 1 }, image = { width: 1280, height: 800 };

function png(boxes, shade) {
  const raw = Buffer.alloc(800 * (1280 * 3 + 1), shade);
  for (let y = 0; y < 800; y++) raw[y * 3841] = 0;
  for (const b of boxes) for (let y = b.y; y < b.y + b.height; y++) for (let x = b.x; x < b.x + b.width; x++) raw.set([32, 96, 160], y * 3841 + 1 + x * 3);
  const chunk = (type, data) => { const t = Buffer.concat([Buffer.from(type), data]), n = Buffer.alloc(4), c = Buffer.alloc(4); n.writeUInt32BE(data.length); c.writeUInt32BE(crc32(t)); return Buffer.concat([n, t, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(1280, 0); head.writeUInt32BE(800, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// ---- 設定 ----
const project = {
  schemaVersion: V, projectId: "prj_demo", name: "社區圖書館", version: 1, url: `${ORIGIN}/`, summary: "示意：社區圖書館網站。主要使用者是想查開放時間、預約活動與查詢借閱紀錄的居民。",
  accessConditions: [], accessCheck: { status: "reachable", checkedAt: time(5), finalUrl: `${ORIGIN}/`, screenshotPath: "projects/prj_demo/access.png", message: "網站可以開啟。" },
  createdAt: time(0), updatedAt: time(5),
};
const persona = (n, name, f, e, p, [scanScope, entryPreference, labelMatching, switchAfter, giveUpAfter, reviewBeforeSubmit], strategySummary) => ({ personaId: `per_0${n}`, name, goal: `示意目標 ${n}：完成圖書館相關事務。`, productFamiliarity: f, operationExperience: e, explorationPatience: p, strategy: { scanScope, entryPreference, labelMatching, switchAfter, giveUpAfter, reviewBeforeSubmit }, strategySummary });
const personas = [
  persona(1, "示意人設一", "low", "low", "low", ["viewport_first", "search_first", "literal", 3, 2, false], "看到合適的項目就動手，很快放棄"),
  persona(2, "示意人設二", "low", "high", "high", ["full_page_first", "navigation_first", "inferential", 2, 6, true], "先捲動看完整頁，再從選單找"),
  persona(3, "示意人設三", "high", "medium", "medium", ["viewport_first", "content_first", "inferential", 1, 4, false], "看到相近的詞就點，沒反應就換"),
  persona(4, "示意人設四", "medium", "low", "high", ["viewport_first", "navigation_first", "literal", 3, 6, true], "沒有反應時會重複按同一個按鈕確認"),
  persona(5, "示意人設五", "medium", "high", "low", ["full_page_first", "content_first", "literal", 1, 2, true], "先看完整頁，走不通兩次就放棄"),
  persona(6, "示意人設六", "high", "high", "high", ["full_page_first", "search_first", "literal", 2, 4, true], "先看完整頁再用搜尋，送出前會檢查"),
];
const personaDraft = { schemaVersion: V, personaSetId: "pst_demo", projectId: project.projectId, projectVersion: 1, version: 1, status: "draft", confirmation: null, personas, assumptions: ["示意假設：簡介未說明是否需要會員。"], promptVersion: "persona-generation-2.0.0", createdAt: time(60) };
const personaSet = { ...personaDraft, status: "confirmed", confirmation: { confirmedAt: time(120), contentSha256: d.personaSetContentHash(personaDraft) } };
const task = (n, name, goal, extra) => ({
  taskId: `tsk_0${n}`, name, goal, personaScope: "all", availableData: extra.data ?? [],
  startConditions: { startUrl: `${ORIGIN}/`, session: "fresh", login: "not_required", credentialRef: null, requiredData: [], prerequisiteTaskIds: [], ...extra.start },
  successCriteria: extra.criteria.map(([check, description, expected], i) => ({ criterionId: `crt_0${n}-${i + 1}`, description, check, expected })),
  maxActions: extra.max ?? 30, noProgressLimit: 3,
  allowedScope: { origins: [ORIGIN], description: "只在圖書館網站內操作。" }, stopBoundaries: extra.bounds ?? [],
  missingConditionHandling: "標示為條件不足並停止此任務。",
});
const tasks = [
  task(1, "查開放時間", "確認星期六幾點開門。", { criteria: [["visible_text", "畫面上看得到星期六的開放時間", "星期六 09:00"]] }),
  task(2, "預約活動", "預約一場親子活動，在正式送出前停下。", { max: 5, criteria: [["semantic", "畫面顯示活動預約的確認頁", null]], bounds: [{ boundaryId: "bnd_submit", description: "不可正式送出預約。", blockedLabels: ["確認送出"] }] }),
  task(3, "查借閱紀錄", "找出目前借了哪些書。", { start: { requiredData: ["帳號內至少有一筆借閱紀錄"] }, criteria: [["semantic", "畫面列出目前借閱的書名", null]] }),
];
const specDraft = { schemaVersion: V, taskSpecId: "tsp_demo", projectId: project.projectId, projectVersion: 1, version: 1, personaSetId: personaSet.personaSetId, personaSetVersion: 1, status: "draft", confirmation: null, tasks,
  reviewItems: [{ reviewItemId: "rvi_01", kind: "missing_condition", source: "model", taskId: "tsk_03", message: "查借閱紀錄可能需要登入，請補充測試帳號或調整任務。" }], promptVersion: "task-specification-2.0.0", createdAt: time(180) };
const spec = { ...specDraft, status: "confirmed", confirmation: { confirmedAt: time(240), contentSha256: d.taskSpecContentHash(specDraft) } };
const limits = { modelTurnsPerAction: 2, extraModelTurns: 10, maxConsecutiveIdleTurns: 5, idleReminderAfterTurns: 3, maxInvalidModelOutputs: 3, maxPreparationActions: 15, modelRequestTimeoutMs: 120000, maxModelRetries: 2, actionTimeoutMs: 10000, navigationTimeoutMs: 30000, settleTimeoutMs: 5000, noiseSampleIntervalMs: 500, attemptTimeoutMs: 1200000, maxConsecutiveExecutionErrors: 3 };
const step = (id, effort, maxTokens) => ({ [id]: { promptVersion: `${id}-2.0.0`, promptSha256: d.sha256(`fixture ${id}`), effort, maxTokens } });
const snapshot = {
  target: { kind: "project_url" }, project: { ...project, accessCheck: null }, personaSet, taskSpecification: spec, limits,
  browser: { engine: "chromium", browserVersion: "fixture", playwrightVersion: "1.66.1", headless: true, viewport, locale: "zh-TW", timezone: "Asia/Taipei", colorScheme: "light" },
  model: { provider: "anthropic", modelId: "claude-opus-5-6", verification: "candidate", steps: { ...step("action-decision", "medium", 8000), ...step("outcome-judgment", "high", 16000), ...step("issue-analysis", "high", 16000) }, toolsVersion: TOOLS },
};

// ---- 示意畫面：同網址不同狀態（F06）、捲動、按鈕無反應（F02） ----
const btn = (id, role, label, x, y, width, height) => ({ elementId: id, role, label, box: { x, y, width, height } });
const EL = { hours: btn("e1", "link", "開放時間", 100, 40, 120, 40), menu: btn("e2", "button", "選單", 1100, 40, 100, 40), events: btn("e3", "link", "親子活動", 1000, 100, 200, 40), book: btn("e4", "button", "預約", 560, 500, 160, 48), submit: btn("e5", "button", "確認送出", 560, 600, 160, 48), loans: btn("e6", "link", "我的借閱", 260, 40, 120, 40) };
const SCREEN = {
  home: { path: "/", layers: [], y: 0, els: [EL.hours, EL.loans, EL.menu], shade: 250 },
  homeMenu: { path: "/", layers: ["選單"], y: 0, els: [EL.hours, EL.loans, EL.menu, EL.events], shade: 225 },
  homeScrolled: { path: "/", layers: [], y: 600, els: [], shade: 240 },
  hours: { path: "/hours", layers: [], y: 0, els: [EL.menu], shade: 245 },
  event: { path: "/events/1", layers: [], y: 0, els: [EL.book], shade: 235 },
  confirm: { path: "/events/1/confirm", layers: [], y: 0, els: [EL.submit], shade: 230 },
  login: { path: "/login", layers: [], y: 0, els: [], shade: 220 },
};
const TEXT = { home: "社區圖書館\n開放時間 我的借閱", homeMenu: "社區圖書館\n開放時間 我的借閱\n親子活動", homeScrolled: "最新消息\n頁尾", hours: "開放時間\n星期六 09:00", event: "親子活動\n預約", confirm: "確認預約\n親子活動\n確認送出", login: "請先登入" };
const TITLE = { home: "社區圖書館", homeMenu: "社區圖書館", homeScrolled: "社區圖書館", hours: "開放時間", event: "親子活動", confirm: "確認預約", login: null };
const REGION = { e1: "navigation", e2: "navigation", e3: "navigation", e6: "navigation", e4: "main", e5: "main" };
const files = new Map();

// revised：測修改版時的 { target, scripts, comparison }；其餘設定完全沿用。
function buildRun({ runId, startSec, stopAfter = null, revised = null }) {
  const runSnapshot = revised ? { ...snapshot, target: revised.target } : snapshot;
  const address = (path) => (revised ? d.PREVIEW_ORIGIN + (path === "/" ? "/index.html" : path) : ORIGIN + path);
  let clock = startSec, nAct = 0, nEv = 0;
  const attempts = [], actions = [], evidence = [], tag = runId.slice(4);
  const tick = (s = 2) => time((clock += s));
  const createdAt = tick(), startedAt = tick();
  let stopRequestedAt = null;
  function shoot(ctx, name) {
    const s = SCREEN[name], id = `evd_${tag}-${String(++nEv).padStart(3, "0")}`, data = png(s.els.map((e) => e.box), s.shade), url = address(s.path);
    const e = { schemaVersion: V, evidenceId: id, ...ctx, phase: "task", kind: "screenshot", capturedAt: tick(1), pageTitle: TITLE[name], resourcePath: `evidence/${id}.png`, mediaType: "image/png", sha256: d.sha256(data), byteLength: data.length, image, viewport, scroll: { x: 0, y: s.y }, url,
      state: { pageKey: url, openLayers: s.layers, layoutSha256: d.hashJson({ elements: s.els.map(({ role, label, box }) => ({ role, label, box })), visibleText: TEXT[name] }) }, stateKeySha256: "", progressSha256: d.hashJson(name), screenGroupId: "", visibleText: TEXT[name], visibleTextTruncated: false,
      canScroll: { up: s.y > 0, down: s.path === "/" && s.y === 0, left: false, right: false }, noiseRegionCount: 0, maskedRegionCount: 0 };
    e.stateKeySha256 = d.stateKeyHash(e); e.screenGroupId = d.screenGroupId(e.stateKeySha256);
    evidence.push(e); files.set(`${runId}/${e.resourcePath}`, data);
    return e;
  }
  // step: [kind, 目標, 之後的畫面, 覆寫]
  function play(p, t, order, script) {
    const attemptId = `att_${tag}-${String(order).padStart(2, "0")}`, ctx = { runId, personaId: p.personaId, taskId: t.taskId, attemptId };
    const began = tick();
    let now = "home", before = shoot(ctx, now), seq = 0;
    const first = before;
    for (const [kind, el, to, o = {}] of script.steps) {
      const rejected = o.reject, a = {
        schemaVersion: V, actionId: `act_${tag}-${String(++nAct).padStart(3, "0")}`, ...ctx, phase: "task", sequence: ++seq, modelTurn: seq, kind, target: el && { elementId: el.elementId, role: el.role, label: el.label, region: REGION[el.elementId], box: el.box }, modelReason: "示意：依畫面上看得到的內容操作。",
        params: kind === "click" ? { targeting: "element", requestedPoint: null, clickCount: 1 } : kind === "scroll" ? { direction: "down", amountPx: 600 } : { destination: "back" },
        status: rejected ? "rejected" : "succeeded", dispatched: !rejected, settled: true, stateChanged: false, progressResult: "progress", sameActionKey: "", noProgressStreak: 0,
        url: before.url, urlAfter: null, beforeEvidenceId: before.evidenceId, afterEvidenceId: null, click: null, error: rejected ? { code: "stop_boundary", message: "已到達停止邊界，未送出此操作。" } : null, startedAt: tick(), endedAt: null,
      };
      if (kind === "click" && !rejected) a.click = { point: { x: el.box.x + el.box.width / 2, y: el.box.y + el.box.height / 2 }, clickCount: 1, viewport, scroll: before.scroll, image, screenGroupId: before.screenGroupId };
      const after = shoot(ctx, to);
      Object.assign(a, { afterEvidenceId: after.evidenceId, urlAfter: after.url, stateChanged: before.progressSha256 !== after.progressSha256, endedAt: tick(1), sameActionKey: d.sameActionKey(a, before) });
      actions.push(a); before = after; now = to;
    }
    const shots = new Map(evidence.map((e) => [e.evidenceId, e])), own = actions.filter((a) => a.attemptId === attemptId);
    d.replayProgress(d.progressSteps(own, shots)).forEach((x, i) => Object.assign(own[i], x));
    const judge = script.verdict && { blockedReason: null, blockedRationale: null, blockedEvidenceIds: [], criteria: t.successCriteria.map((c) => ({ criterionId: c.criterionId, verdict: script.verdict, judgedBy: c.check === "semantic" ? "model" : "executor", rationale: script.why, quote: script.verdict === "met" ? before.visibleText.split("\n")[0] : null, evidenceIds: [before.evidenceId] })) };
    const interrupted = script.outcome === "interrupted", blocked = script.outcome === "blocked_precondition";
    if (interrupted) stopRequestedAt = tick(1);
    const state = { stopReason: interrupted ? null : script.stop, judgmentStatus: judge ? "judged" : "not_judged", judgment: judge || null, deadEndCount: d.deadEndCount(own, shots), previewLimits: script.limits ?? [] };
    const result = d.deriveOutcome({ ...state, scheduleStatus: interrupted ? "interrupted" : "finished" }, reasons);
    if (!interrupted && result.outcome !== script.outcome) throw new Error(`${attemptId} 的示意結果與規則不同`);
    const claim = { persona_claimed_completed: "completed", persona_gave_up: "gave_up", persona_reported_blocked: "blocked" }[state.stopReason];
    attempts.push({ schemaVersion: V, attemptId, runId, personaId: p.personaId, taskId: t.taskId, order, scheduleStatus: interrupted ? "interrupted" : "finished", scheduleReason: interrupted ? "user_stopped" : null,
      ...state, ...result, outcomeMessage: script.why, reviewReasons: d.deriveReviewReasons({ ...state, ...result }, p.strategy.giveUpAfter),
      personaReport: claim ? { claim, explanation: "示意：依目前畫面回報。" } : null,
      startConditionCheck: { status: blocked ? "not_met" : "met", message: blocked ? script.why : "起始頁已開啟。", unverified: t.startConditions.requiredData, evidenceIds: [first.evidenceId] },
      actionCount: seq, preparationActionCount: 0, modelTurnCount: seq + (claim ? 1 : 0), modelRetryCount: 0, startedAt: began, endedAt: tick() });
  }
  const notRun = (p, t, order) => attempts.push({ schemaVersion: V, attemptId: `att_${tag}-${String(order).padStart(2, "0")}`, runId, personaId: p.personaId, taskId: t.taskId, order, scheduleStatus: "not_run", scheduleReason: "user_stopped", stopReason: null, outcome: null, outcomeReason: null, outcomeMessage: null, reviewReasons: [], previewLimits: [], startConditionCheck: { status: "not_checked", message: null, unverified: [], evidenceIds: [] }, personaReport: null, judgmentStatus: "not_judged", judgment: null, deadEndCount: 0, actionCount: 0, preparationActionCount: 0, modelTurnCount: 0, modelRetryCount: 0, startedAt: null, endedAt: null });

  const ok = { outcome: "completed", stop: "persona_claimed_completed", verdict: "met", why: "畫面可見成功條件所述內容。" };
  const toEvent = [["click", EL.menu, "homeMenu"], ["click", EL.events, "event"]];
  const T1 = [
    { ...ok, steps: [["click", EL.hours, "hours"]] },
    { ...ok, steps: [["scroll", null, "homeScrolled"], ["navigate", null, "home"], ["click", EL.hours, "hours"]] },
    { ...ok, steps: [["click", EL.hours, "hours"]] },
    { ...ok, stop: "browser_crashed", why: "開放時間已出現並存證，之後瀏覽器才關閉。", steps: [["click", EL.menu, "homeMenu"], ["click", EL.hours, "hours"]] },
    { outcome: "not_completed", stop: "persona_gave_up", verdict: "not_met", why: "兩次走不通後放棄。", steps: [["scroll", null, "homeScrolled"], ["navigate", null, "home"], ["click", EL.menu, "homeMenu"], ["click", EL.menu, "home"]] },
    { outcome: "execution_error", stop: "browser_crashed", why: "瀏覽器意外關閉。", steps: [] },
  ];
  const stuck = { outcome: "not_completed", stop: "no_progress_limit_reached", verdict: "not_met", why: "連續三次按預約，畫面都沒有改變。", steps: [...toEvent, ["click", EL.book, "event"], ["click", EL.book, "event"], ["click", EL.book, "event"]] };
  const T2 = [
    stuck,
    { ...ok, steps: [...toEvent, ["click", EL.book, "event"], ["click", EL.book, "confirm"]] },
    { ...ok, stop: "stop_boundary_reached", why: "確認頁已出現，並在正式送出前停下。", steps: [...toEvent, ["click", EL.book, "confirm"], ["click", EL.submit, "confirm", { reject: true }]] },
    stuck,
    { outcome: "not_completed", stop: "action_limit_reached", verdict: "not_met", why: "用完五次操作仍未到確認頁。", steps: [...toEvent, ["click", EL.book, "event"], ["navigate", null, "homeMenu"], ["click", EL.events, "event"]] },
    { ...ok, steps: [...toEvent, ["click", EL.book, "confirm"]] },
  ];
  const T3 = { outcome: "blocked_precondition", stop: "login_required", why: "查借閱紀錄需要登入，但沒有提供測試帳號。", steps: [] };
  const T2r = personas.map((_, i) => (i === 4 ? { ...stuck, why: "連續三次按預約，畫面都沒有改變；頁面當時連不到外部服務。", limits: ["external_request"] } : { ...ok, steps: [...toEvent, ["click", EL.book, "confirm"]] }));
  const T3r = { ...T3, limits: ["test_data_unavailable"] };
  let order = 0;
  for (const [pi, p] of personas.entries()) for (const [ti, t] of tasks.entries()) {
    order++;
    if (stopAfter && order > stopAfter) notRun(p, t, order);
    else if (stopAfter === order) play(p, t, order, { outcome: "interrupted", why: "使用者停止測試時此任務尚未結束。", steps: toEvent.slice(0, 1) });
    else play(p, t, order, [T1[pi], (revised ? T2r : T2)[pi], revised ? T3r : T3][ti]);
  }
  const endedAt = tick();
  const run = { schemaVersion: V, runId, projectId: project.projectId, status: stopAfter ? "stopped" : "completed", stopReason: stopAfter ? "user_stopped" : null, error: null, analysisStatus: stopAfter ? "not_started" : "completed", snapshot: runSnapshot, snapshotSha256: d.hashJson(runSnapshot), comparison: revised?.comparison ?? null, createdAt, startedAt, stopRequestedAt, endedAt };
  const act = (order, i) => actions.filter((a) => a.attemptId === attempts[order - 1].attemptId)[i];
  const A = (order) => attempts[order - 1].attemptId;
  const analysis = stopAfter
    ? { schemaVersion: V, runId, status: "not_started", message: "本輪由使用者停止，尚未進行分析。", promptVersion: null, modelId: null, generatedAt: null, issues: [], observations: [] }
    : revised ? { schemaVersion: V, runId, status: "completed", message: null, promptVersion: "issue-analysis-2.0.0", modelId: "claude-opus-5-6", generatedAt: endedAt, issues: [],
        observations: [{ observationId: "obs_01", title: "預約按鈕在一次測試中沒有反應", description: "一位人設連按三次「預約」，畫面沒有改變；當時頁面連不到外部服務。", whyUnverified: "可能是預覽環境缺少外部服務，不一定是介面問題。", howToVerify: "把修改版放到能連線的測試站，再測一次。", relatedAttemptIds: [A(14)], evidenceIds: [act(14, 4).afterEvidenceId] }] }
    : { schemaVersion: V, runId, status: "completed", message: null, promptVersion: "issue-analysis-2.0.0", modelId: "claude-opus-5-6", generatedAt: endedAt,
        issues: [
          { issueId: "iss_01", severity: "blocker", title: "預約按鈕按下後沒有反應", observedFact: "在活動頁連續按「預約」三次，畫面沒有任何改變。", impact: "本輪 6 位模擬人設中有 2 位因此無法到達確認頁。", possibleCause: "推測按鈕沒有綁定動作，未經驗證。", affectedAttemptIds: [A(2), A(11)], relatedActionIds: [2, 3, 4].flatMap((i) => [act(2, i).actionId, act(11, i).actionId]),
            reproductionSteps: [0, 1, 2].map((i) => ({ text: ["開啟選單", "進入親子活動", "按「預約」，畫面沒有改變"][i], actionId: act(2, i).actionId })), evidenceIds: [act(2, 4).beforeEvidenceId, act(2, 4).afterEvidenceId, act(11, 4).afterEvidenceId], recommendation: "按下後立即顯示處理中或錯誤訊息，並修正沒有反應的情況。" },
          { issueId: "iss_02", severity: "minor", title: "需要多按一次預約", observedFact: "第一次按「預約」沒有反應，第二次才前往確認頁。", impact: "可完成，但多一次操作。", possibleCause: null, affectedAttemptIds: [A(5)], relatedActionIds: [act(5, 2).actionId], reproductionSteps: [{ text: "按「預約」，畫面沒有改變", actionId: act(5, 2).actionId }], evidenceIds: [act(5, 2).afterEvidenceId], recommendation: "確認按鈕第一次按下就會生效。" },
        ],
        observations: [{ observationId: "obs_01", title: "開放時間入口可能不夠明顯", description: "一位人設查看頁面與選單後沒有找到入口就放棄。", whyUnverified: "只有一次紀錄，且沒有證據顯示入口本身有問題。", howToVerify: "在真人測試中觀察參與者能否自行找到開放時間。", relatedAttemptIds: [A(13)], evidenceIds: [act(13, 0).afterEvidenceId] }] };
  const bundle = { format: "ux-agent-run", schemaVersion: V, exportedAt: tick(60), completeness: stopAfter ? "partial" : "full", disclaimer: "本報告為 AI 模擬測試結果，不代表真人的注意力、行為分布或完成任務所需時間。", run, attempts, actions, evidence, analysis,
    chart: d.chartData({ attempts, actions, evidence }, { personaIds: personas.map((p) => p.personaId), taskIds: tasks.map((t) => t.taskId) }), resources: evidence.map((e) => ({ path: e.resourcePath, sha256: e.sha256, byteLength: e.byteLength })) };
  return bundle;
}
const full = buildRun({ runId: "run_full", startSec: 300 }), stopped = buildRun({ runId: "run_stopped", startSec: 3600, stopAfter: 5 });

// ---- 靜態修改 ----
const before = "document.querySelector('#book').addEventListener('clik', goConfirm);\n", after = before.replace("clik", "click");
const LINKS = "<link rel=\"stylesheet\" href=\"/style.css\"><script src=\"/app.js\"></script>\n", cssBefore = "body { margin: 0 }\n", cssAfter = cssBefore + "#book:active { opacity: 0.6 }\n";
const manifest = [["app.js", before], ["events/1.html", `<!doctype html><title>親子活動</title>${LINKS}`], ["events/1/confirm.html", "<!doctype html><title>確認預約</title><link rel=\"stylesheet\" href=\"/style.css\">\n"], ["hours.html", "<!doctype html><title>開放時間</title>\n"], ["index.html", `<!doctype html><title>社區圖書館</title>${LINKS}`], ["login.html", "<!doctype html>\n"], ["style.css", cssBefore]].map(([path, text]) => ({ path, sha256: d.sha256(text), byteLength: Buffer.byteLength(text) }));
const source = { schemaVersion: V, sourceId: "src_demo", runId: full.run.runId, displayName: "library-site", entryHtml: "index.html", correspondence: { relation: "same_version", note: "與受測網站為同一版。" }, support: { status: "supported", reasons: [] }, manifest, manifestSha256: d.hashJson(manifest), registeredAt: time(7200) };
const plan = { schemaVersion: V, planId: "pln_demo", runId: full.run.runId, analysisSha256: d.analysisHash(full.analysis), sourceId: source.sourceId, baseRevisionId: null, baseManifestSha256: source.manifestSha256, adjustment: null, version: 1, status: "confirmed", confirmation: null,
  items: [{ planItemId: "pit_01", included: true, issueIds: ["iss_01", "iss_02"], purpose: "讓預約按鈕第一次按下就生效。", files: ["app.js"], approach: "把事件名稱的拼字改正。", causeStatus: "confirmed_in_source", expectedEffect: "按下後前往確認頁。", tradeoffs: "無明顯取捨。" }, { planItemId: "pit_02", included: false, issueIds: ["iss_01"], purpose: "加上處理中樣式。", files: ["style.css"], approach: "新增按下後的樣式。", causeStatus: "not_confirmed", expectedEffect: "按下後看得到回饋。", tradeoffs: "多一個狀態要維護。" }], notPlanned: [], promptVersion: "static-change-plan-2.1.0", createdAt: time(7260) };
plan.confirmation = { confirmedAt: time(7300), contentSha256: d.planContentHash(plan) };
// 前後截圖：兩邊都是同一視窗、同一捲動位置。shot 傳 null 代表沒有拍到。
function comparison(revisionId, n, pagePath, planItemIds, shots, sec, reason = "capture_timeout") {
  const comparisonId = `cmp_${revisionId.slice(4)}-${n}`;
  const [b, a] = shots.map((data, i) => {
    if (!data) return { status: "failed", reason };
    const resourcePath = `captures/${comparisonId}-${["before", "after"][i]}.png`;
    files.set(`change/${revisionId}/${resourcePath}`, data);
    return { status: "captured", resourcePath, sha256: d.sha256(data), byteLength: data.length, capturedAt: time(sec + i) };
  });
  return { comparisonId, pagePath, role: n === 1 ? "entry" : "affected", planItemIds, viewport, scroll: { x: 0, y: 0 }, visualChange: b.sha256 && a.sha256 ? (b.sha256 === a.sha256 ? "same" : "changed") : "not_comparable", before: b, after: a, previewLimits: [] };
}
const shotOf = (name, extra = [], shade = SCREEN[name].shade) => png([...SCREEN[name].els.map((e) => e.box), ...extra], shade);
const checks = ["syntax", "resources", "launch", "original_unchanged", "within_scope"].map((name) => ({ name, status: "passed", message: "通過（示意）。" }));
const revision = { schemaVersion: V, revisionId: "rev_demo", projectId: project.projectId, runId: plan.runId, revisionNumber: 1, planId: plan.planId, planVersion: 1, sourceId: source.sourceId, baseRevisionId: null, status: "ready", error: null, workingCopyPath: "revisions/rev_demo/copy", previewEntry: "index.html", originalManifestSha256Before: source.manifestSha256, originalManifestSha256After: source.manifestSha256, baseManifestSha256Before: source.manifestSha256, baseManifestSha256After: source.manifestSha256, copyManifestSha256: null,
  files: [{ path: "app.js", change: "modified", beforeSha256: d.sha256(before), afterSha256: d.sha256(after), afterByteLength: Buffer.byteLength(after), planItemIds: ["pit_01"], unifiedDiff: `--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-${before}+${after}` }],
  // 改的是按下後的行為，兩頁截圖都相同：介面要提示「要操作才看得到」。
  checks, pageComparisons: [comparison("rev_demo", 1, "index.html", ["pit_01"], [shotOf("home"), shotOf("home")], 7360), comparison("rev_demo", 2, "events/1.html", ["pit_01"], [shotOf("event"), shotOf("event")], 7364)], omittedPages: [], createdAt: time(7320), finishedAt: time(7380) };
const copy1 = d.applyFiles(manifest, revision.files);
revision.copyManifestSha256 = d.hashJson(copy1);

// ---- 再次修改：以修改版第 1 版為基礎，產生新計畫與新副本 ----
const plan2 = { ...plan, planId: "pln_again", baseRevisionId: revision.revisionId, baseManifestSha256: revision.copyManifestSha256, adjustment: "希望按下「預約」的當下看得出有反應。", confirmation: null,
  items: [{ planItemId: "pit_11", included: true, issueIds: ["iss_01"], purpose: "按下預約時立即有回饋。", files: ["style.css"], approach: "按下時改變按鈕透明度。", causeStatus: "confirmed_in_source", expectedEffect: "按下的當下按鈕會變淡。", tradeoffs: "無明顯取捨。" }],
  notPlanned: [{ issueId: "iss_02", reason: "修改版第 1 版已經處理。" }], createdAt: time(7500) };
plan2.confirmation = { confirmedAt: time(7560), contentSha256: d.planContentHash(plan2) };
const cssEdit = { path: "style.css", change: "modified", beforeSha256: d.sha256(cssBefore), afterSha256: d.sha256(cssAfter), afterByteLength: Buffer.byteLength(cssAfter), planItemIds: ["pit_11"], unifiedDiff: "--- a/style.css\n+++ b/style.css\n@@ -1 +1,2 @@\n body { margin: 0 }\n+#book:active { opacity: 0.6 }\n" };
const revision2 = { ...revision, revisionId: "rev_again", revisionNumber: 2, planId: plan2.planId, baseRevisionId: revision.revisionId, workingCopyPath: "revisions/rev_again/copy", baseManifestSha256Before: revision.copyManifestSha256, baseManifestSha256After: revision.copyManifestSha256, copyManifestSha256: d.hashJson(d.applyFiles(copy1, [cssEdit])), files: [cssEdit],
  pageComparisons: [comparison("rev_again", 1, "index.html", ["pit_11"], [shotOf("home"), shotOf("home")], 7600), comparison("rev_again", 2, "events/1.html", ["pit_11"], [shotOf("event"), shotOf("event", [{ x: 560, y: 560, width: 160, height: 8 }])], 7604), comparison("rev_again", 3, "events/1/confirm.html", ["pit_11"], [shotOf("confirm"), null], 7608)], createdAt: time(7570), finishedAt: time(7620) };

// ---- 直接測修改版第 1 版：沿用原設定，只換測試對象 ----
const target = { kind: "revision", revisionId: revision.revisionId, revisionNumber: 1, copyManifestSha256: revision.copyManifestSha256, entryHtml: revision.previewEntry, previewOrigin: d.PREVIEW_ORIGIN };
const revised = buildRun({ runId: "run_revised", startSec: 10800, revised: { target, comparison: { baseRunId: full.run.runId, changedSettings: ["test_target"] } } });
const historyItem = (p, revisions) => ({ planId: p.planId, planVersion: p.version, planStatus: p.status, runId: p.runId, sourceId: p.sourceId, baseRevisionId: p.baseRevisionId, createdAt: p.createdAt, revisions: revisions.map((r) => ({ revisionId: r.revisionId, revisionNumber: r.revisionNumber, status: r.status, createdAt: r.createdAt, finishedAt: r.finishedAt, testRunIds: r === revision ? [revised.run.runId] : [] })) });

// ---- 事件、API、模型 ----
const ev = (i, type, data) => ({ schemaVersion: V, eventSeq: i, runId: stopped.run.runId, occurredAt: time(3600 + i), type, data });
const counts = (pending, running, finished, interrupted, not_run) => ({ pending, running, finished, interrupted, not_run });
const progress = (stage, id, c, n = null, m = null) => ({ stage, currentAttemptId: id, currentActionCount: n, currentMaxActions: m, counts: c });
const last = progress("ended", null, counts(0, 0, 4, 1, 13));
const events = [
  ev(1, "run.status_changed", { status: "running", stopReason: null, error: null }),
  ev(2, "progress.updated", progress("executing_task", stopped.attempts[0].attemptId, counts(17, 1, 0, 0, 0), 0, 30)),
  ev(3, "action.recorded", { action: stopped.actions[0] }),
  ev(4, "attempt.status_changed", { attempt: stopped.attempts[0] }),
  ev(5, "run.status_changed", { status: "stopping", stopReason: null, error: null }),
  ev(6, "attempt.status_changed", { attempt: stopped.attempts[4] }),
  ev(7, "progress.updated", last),
  ev(8, "run.status_changed", { status: "stopped", stopReason: "user_stopped", error: null }),
];
const observation = { observationIndex: 1, viewport, scroll: { x: 0, y: 0 }, canScroll: { up: false, down: true, left: false, right: false },
  elements: [{ elementId: "e1", role: "link", visibleLabel: "開放時間", box: EL.hours.box, enabled: true, states: [], value: null, options: null }, { elementId: "e2", role: "clickable", visibleLabel: null, box: EL.menu.box, enabled: true, states: [], value: null, options: null }], visibleText: "社區圖書館\n開放時間", visibleTextTruncated: false, dialog: null, openTabs: 1 };

save("project.json", project);
save("persona-set.draft.json", personaDraft);
save("persona-set.confirmed.json", personaSet);
save("task-specification.confirmed.json", spec);
save("task-specification.needs-review.json", { ...spec, status: "needs_review" });
save("task-specification.draft-no-credential.json", { ...specDraft, tasks: tasks.map((t, i) => (i === 2 ? { ...t, startConditions: { ...t.startConditions, login: "logged_in" } } : t)), reviewItems: [{ reviewItemId: "rvi_02", kind: "missing_credential", source: "program", taskId: "tsk_03", message: "這個任務要先登入，但還沒有選測試帳號。" }] });
for (const b of [full, stopped, revised]) save(`${b.run.runId}/run.json`, b);
for (const [path, data] of files) save(path, data);
save("change/source.json", source); save("change/change-plan.json", plan); save("change/revision.json", revision);
save("change/again/change-plan.json", plan2); save("change/again/revision.json", revision2);
save("events/stopped-run.json", events);
save("api/rename-project.request.json", { name: "圖書館改版" });
save("api/regenerate.request.json", { baseVersion: 1 });
save("api/create-revision-run.request.json", { projectId: project.projectId, target: { kind: "revision", revisionId: revision.revisionId }, personaSetVersion: 1, taskSpecVersion: 1, limits: null, baseRunId: full.run.runId });
save("api/revision-test.response.json", d.revisionTestCheck(revision, full.run, new Set(copy1.map((f) => f.path))));
save("api/run-list.response.json", { items: [revised, stopped, full].map(d.runSummary) });
save("api/change-history.response.json", { items: [historyItem(plan2, [revision2]), historyItem(plan, [revision])] });
save("api/create-plan.request.json", { base: { kind: "source", sourceId: source.sourceId }, adjustment: null });
save("api/create-plan-again.request.json", { base: { kind: "revision", revisionId: revision.revisionId }, adjustment: plan2.adjustment });
save("api/preview.response.json", { beforeUrl: "http://127.0.0.1:4311/index.html", afterUrl: `${d.PREVIEW_ORIGIN}/index.html` });
save("api/entry-required.error.json", { error: { code: "entry_html_required", message: "找到多個可能的首頁，請選一個入口頁面。", retryable: false, requestId: "req-2", details: [], entryCandidates: ["index.html", "mobile/index.html"] } });
save("api/create-project.request.json", { name: project.name, url: project.url, summary: project.summary });
save("api/persona-set.response.json", { personaSet: personaDraft, contentSha256: d.personaSetContentHash(personaDraft), diversityCheck: { passed: true, problems: [] } });
save("api/confirm.request.json", { version: 1, contentSha256: personaSet.confirmation.contentSha256 });
save("api/create-run.request.json", { projectId: project.projectId, target: { kind: "project_url" }, personaSetVersion: 1, taskSpecVersion: 1, limits: null, baseRunId: full.run.runId });
save("api/run-view.response.json", { run: stopped.run, attempts: stopped.attempts, progress: last, lastEventSeq: 8 });
save("api/error.response.json", { error: { code: "task_spec_needs_review", message: "設定已修改，請重新檢視並確認測試任務。", retryable: false, requestId: "req-1", details: [] } });
save("api/settings.response.json", { apiKeyConfigured: false, apiKeySource: null, modelId: "claude-opus-5-6", modelVerification: "candidate", browserReady: true });
save("model/observation.json", observation);
save("model/tool-result.json", { ok: false, actionStatus: "failed", errorCode: "target_obscured", message: "目標被其他內容擋住。", visibleChange: false, observation });
save("model/success-judgment.json", { criteria: [{ criterionId: "crt_01-1", verdict: "met", rationale: "畫面列出星期六的開門時間。", quote: "星期六 09:00", evidenceIds: ["evd_full-002"] }], blockedReason: null, blockedRationale: null, blockedEvidenceIds: [] });
save("model/persona-draft.json", { personas: personas.map(({ personaId, ...p }) => p), assumptions: [] });
console.log(`已產生範例：${[full, stopped, revised].reduce((n, b) => n + b.attempts.length, 0)} 個 attempt、${[full, stopped, revised].reduce((n, b) => n + b.actions.length, 0)} 個操作、${files.size} 張示意截圖`);
