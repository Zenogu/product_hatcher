// 用示範站的已知步驟與點擊位置，核對執行器的實際操作、證據與分組。同時只開一個瀏覽器。
import { afterAll, beforeAll, expect, test } from "vitest";
import { loadExpected, type Step } from "../../../demo-site/expected/index.ts";
import { startDemoSite, type DemoSite } from "../../../demo-site/server.ts";
import { createTaskBrowser, type ActionResult, type TaskBrowser } from "../../../src/server/browser/index.ts";
import { quoteFound } from "../../../src/shared/derive.ts";
import { audit, begin, LIMITS, shownToModel, type Task } from "./task-support.ts";

let site: DemoSite, browser: TaskBrowser;
const expected = new Map(loadExpected().map((e) => [e.scenario, e]));
beforeAll(async () => { [site, browser] = await Promise.all([startDemoSite(), createTaskBrowser({ limits: LIMITS })]); }, 60_000);
afterAll(async () => { await browser?.close(); await site?.close(); }, 60_000);

/** 和正式判定用同一個函式比對文字。 */
const sees = (text: string, visibleText: string) => quoteFound(text, [{ visibleText }]);
const near = (a: number, b: number) => Math.abs(a - b) <= 1;
/** 依預期步驟操作；目標用看得到的文字找，沒有文字的用已知座標所在的元素。 */
async function play(task: Task, step: Step): Promise<ActionResult> {
  const { elements } = task.view(), p = step.point, inside = (e: (typeof elements)[number]) => p && p.x >= e.box.x && p.x <= e.box.x + e.box.width && p.y >= e.box.y && p.y <= e.box.y + e.box.height;
  if (step.action === "scroll") return task.tool("scroll", { elementId: null, direction: "down", amountPx: step.deltaY });
  const element = elements.find(inside);
  if (!element) return task.tool("click", { elementId: null, ...p, clickCount: 1 });
  if (step.label && step.action === "click") expect(element.visibleLabel).toContain(step.label);
  if (step.action === "type") return task.tool("type_text", { elementId: element.elementId, text: step.text, credentialField: null, clearFirst: true });
  if (step.action === "select") {
    const opened = await task.tool("click", { elementId: element.elementId, x: null, y: null, clickCount: 1 });
    expect(opened.action.click!.point).toSatisfy((x: { x: number; y: number }) => near(x.x, p!.x) && near(x.y, p!.y));
    return task.tool("select_option", { elementId: task.id(null, "select"), optionLabel: step.text });
  }
  return task.tool("click", { elementId: element.elementId, x: null, y: null, clickCount: 1 });
}

const runnable = [...expected.values()].flatMap((e) => e.cases.filter((c) => c.steps.length && !c.setup.faults && !c.setup.account && !c.setup.revised && !c.setup.crashAfterSteps).map((c) => [`${e.scenario}/${c.id}`, e, c] as const));
test.for(runnable)("%s：照已知步驟操作", { timeout: 180_000 }, async ([, e, item]) => {
  site.reset();
  const definition = e.tasks.find((t) => t.id === item.task)!, task = await begin(browser, { startUrl: `${site.origin}/${definition.startPage}`, stopBoundaries: definition.stopBoundaries });
  expect(task.started).toMatchObject({ stopReason: null, access: { status: "reachable" } });
  const groups = new Map<string, string>();
  for (const [i, step] of item.steps.entries()) {
    const where = `第 ${i + 1} 步`, before = task.log.evidence.at(-1)!;
    expect(new URL(before.evidence.url).pathname, where).toBe(`/${step.page.replace(/index\.html$/, "")}`.replace(/\/$/, new URL(before.evidence.url).pathname.endsWith("index.html") ? "/index.html" : "/"));
    if (step.screen) {
      const known = groups.get(step.screen);
      if (known) expect(before.evidence.screenGroupId, where).toBe(known);
      // 契約的分組只看文字與元素，canvas 只有像素改變時仍是同一組（已知限制，見任務回報）。
      else if (item.steps[i - 1]?.after?.pixelsOnly) expect(before.evidence.screenGroupId, where).toBe(groups.get(item.steps[i - 1]!.screen!));
      else { expect([...groups.values()], where).not.toContain(before.evidence.screenGroupId); groups.set(step.screen, before.evidence.screenGroupId); }
    }
    if (step.scroll) expect(before.evidence.scroll, where).toEqual(step.scroll);
    const { action, toolResult, evidence } = await play(task, step);
    expect(action, where).toMatchObject({ status: "succeeded", dispatched: true, settled: true });
    if (step.action === "click") expect(near(action.click!.point.x, step.point!.x) && near(action.click!.point.y, step.point!.y), `${where} ${JSON.stringify(action.click!.point)}`).toBe(true);
    for (const text of step.after?.visible ?? []) expect(sees(text, evidence!.visibleText + toolResult.observation!.elements.map((x) => x.value).join("\n")), `${where}：${text}`).toBe(true);
    if (step.after?.unchanged) expect(action, where).toMatchObject({ progressResult: "no_progress", stateChanged: false });
    if (step.after?.pixelsOnly) expect(action, where).toMatchObject({ progressResult: "indeterminate", stateChanged: false, target: null });
  }
  const last = task.log.evidence.at(-1)!.evidence;
  for (const text of item.end.visible) expect(sees(text, last.visibleText), text).toBe(true);
  for (const text of item.end.notVisible ?? []) expect(sees(text, last.visibleText), text).toBe(false);
  for (const path of e.mustNotRequest) expect(site.requests.map((r) => r.path)).not.toContain(path);
  const shown = shownToModel(task);
  expect(shown).not.toContain(site.origin);
  for (const m of e.markers ?? []) if (!m.opens) expect(shown).not.toContain(m.value);
  if (e.scenario === "F02") expect(task.actions().at(-1)!.noProgressStreak).toBe(3);
  if (item.id === "menu") expect(task.actions().slice(0, 3).map((a) => a.progressResult)).toEqual(["progress", "progress", "no_progress"]);
  audit(expect, task);
});
