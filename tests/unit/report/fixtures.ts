// 報告測試共用：以契約範例為底的各種狀態，以及離線 HTML 的組法。
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VALID = new URL("../../../contracts/examples/valid/", import.meta.url);
type Name = "run_full" | "run_stopped" | "run_revised";
export const example = (name: Name): any => JSON.parse(readFileSync(new URL(`${name}/run.json`, VALID), "utf8"));
const change = (name: Name, edit: (data: any) => void) => { const data = example(name); edit(data); return data; };

const analysis = (status: string, message: string | null) => (d: any) => {
  d.run.analysisStatus = d.analysis.status = status;
  Object.assign(d.analysis, { message, promptVersion: null, modelId: null, generatedAt: null, issues: [], observations: [] });
};
export const analyzing = () => change("run_full", analysis("running", null));
export const analysisFailed = () => change("run_full", analysis("failed", "目前連不上 Claude。"));
export const noIssues = () => change("run_full", (d) => { d.analysis.issues = []; d.analysis.observations = []; });
const abort = (reason: "run_failed" | "app_interrupted", error: { code: string; message: string }) => () => change("run_stopped", (d) => {
  Object.assign(d.run, { status: "failed", stopReason: reason, error, stopRequestedAt: null });
  for (const a of d.attempts) if (a.scheduleReason) Object.assign(a, { scheduleReason: reason, outcomeMessage: null });
});
export const aborted = abort("run_failed", { code: "model_quota_exceeded", message: "請到 Claude 主控台確認額度。" });
export const closed = abort("app_interrupted", { code: "app_interrupted", message: "本工具在測試途中關閉。" });
/** 一開始就停止：沒有任何操作、畫面或結果。 */
export const nothingRun = () => change("run_stopped", (d) => {
  const blank = d.attempts.at(-1);
  d.attempts = d.attempts.map((a: any) => ({ ...blank, attemptId: a.attemptId, personaId: a.personaId, taskId: a.taskId, order: a.order }));
  d.actions = []; d.evidence = []; d.resources = [];
  d.chart.groups = []; d.chart.totals = { clickCount: 0, personaCount: 0, taskCount: 0 };
});
export const partialAnalyzed = () => change("run_stopped", (d) => {
  const full = example("run_full"), rename = (id: string) => id.replace("_full-", "_stopped-"), issue = full.analysis.issues[0];
  const own = new Set(d.actions.filter((a: any) => a.attemptId === "att_stopped-02").map((a: any) => a.actionId));
  d.run.analysisStatus = "completed";
  d.analysis = { ...full.analysis, runId: "run_stopped", observations: [], issues: [{
    ...issue, impact: "本輪 1 位模擬人設因此無法到達確認頁。", affectedAttemptIds: ["att_stopped-02"], relatedActionIds: issue.relatedActionIds.map(rename).filter((id: string) => own.has(id)),
    reproductionSteps: issue.reproductionSteps.map((s: any) => ({ ...s, actionId: rename(s.actionId) })), evidenceIds: ["evd_stopped-007", "evd_stopped-008"],
  }] };
});

/** 任務數上限五個，加長的名稱。 */
export const fiveTasks = () => change("run_full", (d) => {
  const { tasks } = d.run.snapshot.taskSpecification;
  for (const n of [4, 5]) {
    tasks.push({ ...tasks[2], taskId: `tsk_0${n}`, name: `確認第 ${n} 種活動的報名方式與費用` });
    d.attempts.push(...d.attempts.filter((a: any) => a.taskId === "tsk_03").map((a: any) => ({ ...a, attemptId: `${a.attemptId}-${n}`, taskId: `tsk_0${n}` })));
  }
});

/** 在捲動 600 px 的畫面放三次已知位置的點擊（含小數與邊緣），用來核對座標。 */
export const SCROLLED = [{ x: 321.5, y: 77.25 }, { x: 3, y: 797 }, { x: 1277.5, y: 400 }];
export const scrolled = () => change("run_full", (d) => {
  const shot = d.evidence.find((e: any) => e.scroll.y === 600), before = d.actions.find((a: any) => a.beforeEvidenceId === shot.evidenceId) ?? d.actions[0];
  SCROLLED.forEach((point, i) => d.actions.push({
    ...before, actionId: `act_scrolled-${i}`, personaId: shot.personaId, taskId: shot.taskId, attemptId: shot.attemptId, phase: "task", sequence: 90 + i, kind: "click", target: null, dispatched: true,
    params: { targeting: "point", requestedPoint: point, clickCount: 1 }, beforeEvidenceId: shot.evidenceId,
    click: { point, clickCount: 1, viewport: shot.viewport, scroll: shot.scroll, image: shot.image, screenGroupId: shot.screenGroupId },
  }));
});

/** 受測網站與模型可能帶進來的每一種文字，都換成會執行程式的 HTML。 */
export const ATTACK = `</script><script>window.pwned=1</script><img src=x onerror="window.pwned=1"><b>粗體</b>`;
export const injected = () => change("run_full", (d) => {
  const { project, personaSet, taskSpecification } = d.run.snapshot;
  project.name = project.summary = ATTACK;
  for (const p of personaSet.personas) p.name += ATTACK;
  for (const t of taskSpecification.tasks) { t.name += ATTACK; t.goal = ATTACK; t.successCriteria[0].description = ATTACK; }
  for (const e of d.evidence) { e.pageTitle = ATTACK; e.state.openLayers = e.state.openLayers.map(() => ATTACK); }
  for (const a of d.actions) { a.modelReason = ATTACK; if (a.target) a.target.label = ATTACK; }
  for (const a of d.attempts) { if (a.outcomeMessage) a.outcomeMessage = ATTACK; for (const c of a.judgment?.criteria ?? []) { c.rationale = ATTACK; c.quote = ATTACK; } }
  for (const i of d.analysis.issues) { Object.assign(i, { title: ATTACK, observedFact: ATTACK, impact: ATTACK, possibleCause: ATTACK, recommendation: ATTACK }); for (const s of i.reproductionSteps) s.text = ATTACK; }
  for (const o of d.analysis.observations) Object.assign(o, { title: ATTACK, description: ATTACK, whyUnverified: ATTACK, howToVerify: ATTACK });
});

/** 依 ADR-0004 組成單一 HTML：資料、樣式、程式內嵌，CSP 只允許這一段程式與本地圖片。需要先執行 npm run build。 */
export function offlineHtml(data: unknown): string {
  const read = (file: string) => readFileSync(new URL(`../../../dist/report/${file}`, import.meta.url), "utf8");
  const script = read("report.js").replaceAll("</script", "<\\/script");
  const csp = `default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`;
  return `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>測試報告</title><style>${read("report.css")}</style></head>`
    + `<body><div id="report"></div><script type="application/json" id="report-data">${JSON.stringify(data).replaceAll("<", "\\u003c")}</script><script>${script}</script></body></html>`;
}
/** 寫出解壓縮後的樣子（report.html 與 evidence/），回傳 HTML 路徑。 */
export function writeReport(folder: string, data: any, { images = true } = {}): string {
  mkdirSync(folder, { recursive: true });
  if (images) cpSync(new URL(`${data.run.runId}/evidence`, VALID), join(folder, "evidence"), { recursive: true });
  const file = join(folder, "report.html");
  writeFileSync(file, offlineHtml(data));
  return file;
}
