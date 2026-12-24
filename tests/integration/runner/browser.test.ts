// 用真的 Chromium 與示範站跑完整的任務迴圈；模型是照已知步驟回答的假伺服器。一次跑一個情境。
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { loadExpected, type Case, type Step } from "../../../demo-site/expected/index.ts";
import { DEMO_ACCOUNTS, startDemoSite, type DemoSite } from "../../../demo-site/server.ts";
import { createTaskBrowser, type TaskBrowser, type ToolCall } from "../../../src/server/browser/index.ts";
import { quoteFound } from "../../../src/shared/derive.ts";
import { limiter, ownBrowsers } from "../browser/support.ts";
import { claude, evidenceIn, finish, look, metBy, notMet, onlyAppends, verdict, world, type Brain, type Judge, type View } from "./support.ts";

let site: DemoSite;
/** 電腦忙碌時關閉要很久，所以在背景關；連同正在關閉的，同時最多兩個。 */
const slots = limiter(2), closing: Promise<void>[] = [];
let release = () => {};
const launch = (limits: Parameters<typeof createTaskBrowser>[0]["limits"]) => new Promise<TaskBrowser>((ready, failed) => {
  closing.push(slots(1, async () => {
    const browser = await createTaskBrowser({ limits });
    const done = new Promise<void>((go) => { release = go; });
    ready(browser);
    await done;
    await browser.close();
  }).catch(failed));
});
beforeAll(async () => { site = await startDemoSite(); });
afterEach(() => release());
afterAll(async () => {
  await Promise.all(closing);
  await site?.close();
  // 子程序可能比主程序晚一點結束；最後仍必須一個都不剩。
  await vi.waitFor(async () => expect(await ownBrowsers(), "殘留的 Chromium 程序").toEqual([]), { timeout: 20_000, interval: 500 });
}, 120_000);

const sees = (view: View, text: string) => quoteFound(text, [{ visibleText: view.observation.visibleText }]);
/** 一個已知步驟 → 一到兩次工具呼叫；目標只從模型看得到的元素中找。 */
function calls(step: Step): ((view: View) => ToolCall)[] {
  const target = (view: View) => view.observation.elements.find(({ box }) => step.point && step.point.x >= box.x && step.point.x <= box.x + box.width && step.point.y >= box.y && step.point.y <= box.y + box.height)?.elementId ?? null;
  const reason = "依畫面操作", click = (view: View): ToolCall => { const elementId = target(view); return { name: "click", input: { elementId, x: elementId ? null : step.point!.x, y: elementId ? null : step.point!.y, clickCount: 1, reason } }; };
  if (step.action === "scroll") return [() => ({ name: "scroll", input: { elementId: null, direction: "down", amountPx: step.deltaY, reason } })];
  if (step.action === "type") return [(view) => ({ name: "type_text", input: { elementId: target(view), text: step.text, credentialField: null, clearFirst: true, reason } })];
  return step.action === "select" ? [click, (view) => ({ name: "select_option", input: { elementId: view.observation.elements.find((e) => e.role === "select")!.elementId, optionLabel: step.text, reason } })] : [click];
}

async function crash() {
  for (const { pid } of (await ownBrowsers()).filter((p) => p.type === "renderer")) process.kill(pid);
}

function brainFor({ steps, setup, end, results }: Case, id: string, stop: () => void): Brain {
  const list = steps.flatMap(calls), ending = results.find((r) => r.stopReason?.startsWith("persona_"));
  let n = 0;
  return async (view) => {
    if (view.turn === 1) return look;
    const last = n === list.length - 1, next = list[n];
    if (next) {
      n++;
      if (last && id === "stop-in-flight") setTimeout(stop, 500);
      return next(view);
    }
    if (results[0]!.scheduleStatus === "interrupted") { setTimeout(stop, 50); return () => {}; }
    if (setup.crashAfterSteps) { await crash(); return look; }
    if (results[0]!.stopReason === "no_progress_limit_reached") return list.at(-1)!(view);
    if (!end.visible.every((text) => sees(view, text)) && view.turn < 20) return look; // 內容還在載入
    return finish({ persona_claimed_completed: "completed", persona_gave_up: "gave_up", persona_reported_blocked: "blocked" }[ending!.stopReason!]!);
  };
}

async function prepare(scenario: string, id: string, tasks = 1) {
  const e = loadExpected().find((x) => x.scenario === scenario)!, item = e.cases.find((c) => c.id === id)!, definition = e.tasks.find((t) => t.id === item.task)!, { account, wrongPassword, faults = [] } = item.setup;
  site.reset();
  site.setFaults(faults);
  const known = account && DEMO_ACCOUNTS[account];
  const w = await world({
    origin: site.origin, login: known ? { username: known.account, password: wrongPassword ? "FAKE-wrong-password" : known.password } : null,
    ...(/hang|in-flight/.test(id) && { limits: { navigationTimeoutMs: 15_000 } }),
    tasks: Array.from({ length: tasks }, (_, i) => ({
      goal: definition.goal, availableData: definition.availableData as never, noProgressLimit: 3, successCriteria: definition.successCriteria.map(({ id: key, ...c }) => ({ ...c, criterionId: `crt_${key}${i || ""}` })) as never,
      stopBoundaries: definition.stopBoundaries.map((b, j) => ({ ...b, boundaryId: `bnd_${j}` })) as never,
      startConditions: { startUrl: `${site.origin}/${definition.startPage}`, ...(i && { session: "continue" as const }), ...(known && { login: "logged_in" as const, credentialRef: "cred_test" }) },
    })),
  });
  const wanted = item.results.find((r) => Object.keys(r.criteria).length) ?? item.results[0]!;
  const judge: Judge = (body) => {
    const evidence = evidenceIn(body), shown = evidence.at(-1)!.evidenceId, semantic = definition.successCriteria.filter((c) => c.check === "semantic");
    return verdict(semantic.map((c) => (wanted.criteria[c.id] === "met" ? metBy(`crt_${c.id}`, shown) : notMet(`crt_${c.id}`))), wanted.blockedReason ? { blockedReason: wanted.blockedReason as never, blockedRationale: "畫面上的說明", blockedEvidenceIds: [shown] } : {});
  };
  const open = () => launch(w.run.snapshot.limits);
  return { e, item, w, judge, open, known };
}

const SCENARIOS = ["F01", "F02", "F03", "F04", "F05", "F06", "F09"];
const cases = loadExpected().filter((e) => SCENARIOS.includes(e.scenario)).flatMap((e) => e.cases.filter((c) => !c.setup.revised).map((c) => [e.scenario, c.id] as const));
describe("示範站", () => {
  test.for(cases)("%s/%s", { timeout: 180_000 }, async ([scenario, id]) => {
    const { e, item, w, judge, open, known } = await prepare(scenario, id), ai = await claude(brainFor(item, id, () => w.stop.abort()), judge), result = await w.attempt(ai, open), { attempt: a } = result;
    const verdicts = Object.fromEntries((a.judgment?.criteria ?? []).map((c) => [c.criterionId.slice(4), c.verdict]));
    // 照劇本的 Persona 不會先試其他方法，放棄時可能被標為太早；其餘欄位必須與預期完全相同。
    const actual = { scheduleStatus: a.scheduleStatus, scheduleReason: a.scheduleReason, stopReason: a.stopReason, criteria: verdicts, blockedReason: a.judgment?.blockedReason ?? null, outcome: a.outcome, outcomeReason: a.outcomeReason, reviewReasons: a.reviewReasons.filter((r) => r !== "early_give_up") };
    expect(item.results, `${a.outcomeMessage}（${result.error}）`).toContainEqual(actual); // 失敗時顯示原始錯誤
    const saved = await w.audit(result), sent = JSON.stringify(ai.requests);
    onlyAppends(ai.decisions);
    expect(result.endsRun).toBeNull();
    expect(sent).not.toContain(site.origin);
    for (const m of e.markers ?? []) if (!m.opens) expect(sent).not.toContain(m.value);
    for (const path of e.mustNotRequest) expect(site.requests.map((r) => r.path)).not.toContain(path);
    if (known) for (const secret of [known.account, known.password]) { expect(sent).not.toContain(secret); expect(JSON.stringify(saved)).not.toContain(secret); }
    if (a.startConditionCheck.status === "met") expect(saved.evidence.filter((x) => x.phase === "task").length).toBeGreaterThan(0); // 出錯或停止時仍保留已有畫面
    if (known && a.outcome !== "blocked_precondition") expect(a.preparationActionCount).toBe(4);
    if (scenario === "F02") expect(a).toMatchObject({ deadEndCount: 1 });
    if (id === "stop-in-flight") expect(saved.actions.at(-1)!.status).not.toBe("succeeded");
    if (id === "icon-only") expect(saved.actions[0]!.target!.label).toBeNull();
  });

  test("沿用工作階段：第二個任務不必再登入", { timeout: 180_000 }, async () => {
    const { item, w, judge, open } = await prepare("F03", "ready", 2), browser = await open(), results = [];
    for (const task of [0, 1]) results.push(await w.attempt(await claude(brainFor(item, "ready", () => {}), judge), browser, { task }));
    expect(results.map((r) => [r.attempt.outcome, r.attempt.preparationActionCount])).toEqual([["completed", 4], ["completed", 0]]);
    await w.audit(results[1]!);
  });
});
