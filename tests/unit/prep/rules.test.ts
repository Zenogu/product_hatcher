// evals/cases 中標示由 T08 驗證的規則案例，以及草稿轉換與送出內容的檢查。
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { acceptPersonas, acceptTasks, buildRequest, DraftRejected } from "../../../src/server/prep/generate.ts";
import { diversityCheck, isOwnAddress, leakLint, programReviewItems, taskProblems } from "../../../src/server/prep/rules.ts";
import { loadPrompts } from "../../../src/server/model/prompts.ts";

const ROOT = new URL("../../../", import.meta.url);
const json = (path: string) => JSON.parse(readFileSync(new URL(path, ROOT), "utf8"));
const cases = [...json("evals/cases/persona.json"), ...json("evals/cases/tasks.json")].filter((c: any) => c.verify_in === "T08");
const fields: string[] = json("contracts/catalog/persona-strategy.v1.json").fields.map((f: any) => f.field);
const personas = () => json("contracts/examples/valid/persona-set.confirmed.json").personas;
const taskFields = json("contracts/schemas/task-specification.schema.json").$defs.task.properties;
const tasks = () => json("contracts/examples/valid/task-specification.confirmed.json").tasks;

describe("評估案例", () => {
  test("T08 的案例都有對應的檢查", () => expect(cases.map((c: any) => c.id).sort()).toEqual(["PER-02", "PER-03", "TSK-02", "TSK-03"]));
  test.each(cases.filter((c: any) => c.rule === "persona_diversity"))("$id $title", ({ input, expected }: any) => {
    const result = diversityCheck(input.strategies.map((values: unknown[]) => ({ strategy: Object.fromEntries(fields.map((f, i) => [f, values[i]])) })));
    expect(result.passed).toBe(expected.accepted);
    expect(result.problems.join()).not.toMatch(/[a-z]{4}/i); // 直接顯示給使用者，不可出現欄位名稱
  });
  test.each(cases.filter((c: any) => c.rule === "leak_lint"))("$id $title", ({ input, expected }: any) => {
    expect(leakLint(input.goal, input.visible_labels) !== null).toBe(expected.flagged);
  });
});

test("目標出現畫面上的名稱就提醒；單一個字不算", () => {
  expect(leakLint("透過書香直送借書", ["書香直送"])).toContain("書香直送");
  expect(leakLint("借一本書", ["書", " "])).toBeNull();
});

test("本工具自己的位址，包含改用的埠", () => {
  for (const url of ["http://127.0.0.1:4310/", "http://localhost:4312", "http://127.0.0.1:5000/a", "http://[::1]:5000"]) expect(isOwnAddress(url, 5000), url).toBe(true);
  for (const url of ["http://127.0.0.1:4173/", "https://example.com:5000", "https://example.com"]) expect(isOwnAddress(url, 5000), url).toBe(false);
});

test("程式提醒：缺帳號、來不及換方法、沒有觀察時沿用上次結果，編號固定", () => {
  const list = tasks(), people = personas();
  list[0].startConditions.login = "logged_in";
  for (const p of people) p.strategy.switchAfter = 2;
  people[0].strategy.switchAfter = 3;
  list.forEach((t: any, i: number) => { t.noProgressLimit = i === 1 ? 3 : 4; }); // 相等也算來不及
  const items = programReviewItems(list, people, [], null);
  expect(items.filter((x) => x.kind === "missing_credential").map((x) => x.taskId)).toEqual([list[0].taskId]);
  expect(items.filter((x) => x.kind === "strategy_limit_conflict").map((x) => x.taskId)).toEqual([list[1].taskId]);
  expect(items.find((x) => x.kind === "strategy_limit_conflict")!.message).toContain(people[0].name);
  expect(programReviewItems(list, people, [], null)).toEqual(items);

  const goal = list[2].goal, flagged = programReviewItems(list, people, [goal], null);
  const leaks = (next: any[]) => programReviewItems(next, people, null, { tasks: list, reviewItems: flagged } as any).filter((x) => x.kind === "leak_risk").length;
  expect(leaks(list)).toBe(1);
  expect(leaks(list.map((t: any) => ({ ...t, goal: "完成一件事" })))).toBe(0);
});

test.each([[2, 2], [2, 3], [2, 4], [3, 2], [3, 3], [3, 4]])("換方法 %i 次、提前停止 %i 次", (switchAfter, noProgressLimit) => {
  const [task] = tasks(), people = personas();
  for (const p of people) p.strategy.switchAfter = 1;
  people[4].strategy.switchAfter = switchAfter; // 只要有一位來不及就提醒
  const items = programReviewItems([{ ...task, noProgressLimit }], people, [], null).filter((x) => x.kind === "strategy_limit_conflict");
  expect(items).toHaveLength(switchAfter >= noProgressLimit ? 1 : 0);
});

test("採用預設次數時，任何固定的換方法次數都來得及", () => {
  const values: number[] = json("contracts/catalog/persona-strategy.v1.json").fields.find((f: any) => f.field === "switchAfter").options.map((o: any) => o.value);
  expect(Math.max(...values)).toBeLessThan(taskFields.noProgressLimit.default);
});

test.each<[string, (t: any[]) => void, string]>([
  ["任務編號重複", (t) => { t[1].taskId = t[0].taskId; }, "/tasks"],
  ["成功條件編號重複", (t) => { t[1].successCriteria[0].criterionId = t[0].successCriteria[0].criterionId; }, "/tasks"],
  ["第一個任務接續", (t) => { t[0].startConditions.session = "continue"; }, "/tasks/0/startConditions/session"],
  ["前置任務在後面", (t) => { t[0].startConditions.prerequisiteTaskIds = [t[1].taskId]; }, "/tasks/0/startConditions/prerequisiteTaskIds"],
  ["起始頁不在允許的網站", (t) => { t[1].startConditions.startUrl = "https://other.example/"; }, "/tasks/1/startConditions/startUrl"],
  ["指向本工具", (t) => { t[1].allowedScope.origins.push("http://127.0.0.1:4311"); }, "/tasks/1/allowedScope/origins/1"],
  ["沒有登錄的帳號", (t) => { t[0].startConditions.credentialRef = "cred_x"; }, "/tasks/0/startConditions/credentialRef"],
])("跨欄位規則：%s", (_, change, path) => {
  const list = tasks(), known = list.flatMap((t: any) => t.startConditions.credentialRef ?? []);
  expect(taskProblems(list, { port: 4310, credentialRefs: known })).toEqual([]);
  change(list);
  expect(taskProblems(list, { port: 4310, credentialRefs: known }).map((x) => x.path)).toEqual([path]);
});

const draftTask = (n: number) => ({
  name: `任務${n}`, goal: "完成一件事", availableData: [], session: "fresh", login: "not_required", requiredData: [], prerequisiteTaskNumbers: [] as number[],
  successCriteria: [{ description: "看到結果", check: "semantic", expected: null as string | null }], allowedScopeDescription: "網站內", stopBoundaries: [], missingConditionHandling: "停止",
});
const defaults = { startUrl: "https://site.example/", origins: ["https://site.example"], credentialRef: null, port: 4310 };

describe("模型草稿轉成任務", () => {
  test("編號換成識別碼，預設值由程式填入", () => {
    const draft: any = { tasks: [draftTask(1), draftTask(2), { ...draftTask(3), prerequisiteTaskNumbers: [1] }], missingConditions: [{ taskNumber: 2, condition: "沒有訂單", neededFromUser: "一筆訂單" }], leakRisks: [] };
    const { tasks: got, modelItems } = acceptTasks(draft, defaults);
    expect(got[2]!.startConditions.prerequisiteTaskIds).toEqual([got[0]!.taskId]);
    expect(got[0]).toMatchObject({ maxActions: taskFields.maxActions.default, noProgressLimit: taskFields.noProgressLimit.default, startConditions: { startUrl: defaults.startUrl } });
    expect(modelItems).toMatchObject([{ kind: "missing_condition", source: "model", taskId: got[1]!.taskId }]);
  });
  test.each<[string, (d: any) => void]>([
    ["只有兩個任務", (d) => { d.tasks.pop(); }],
    ["六個任務", (d) => { d.tasks.push(draftTask(4), draftTask(5), draftTask(6)); }],
    ["前置任務指向自己", (d) => { d.tasks[1].prerequisiteTaskNumbers = [2]; }],
    ["提醒指向不存在的任務", (d) => { d.leakRisks = [{ taskNumber: 9, text: "x" }]; }],
    ["猜測網址", (d) => { d.tasks[0].successCriteria[0] = { description: "x", check: "url_contains", expected: "/done" }; }],
    ["語意條件附上預期文字", (d) => { d.tasks[0].successCriteria[0].expected = "x"; }],
    ["空白名稱", (d) => { d.tasks[0].name = " "; }],
  ])("退回：%s", (_, change) => {
    const draft: any = { tasks: [1, 2, 3].map(draftTask), missingConditions: [], leakRisks: [] };
    change(draft);
    expect(() => acceptTasks(draft, defaults)).toThrow(DraftRejected);
  });
});

test("人設必須六位；太相似時只有最後一次才保留", () => {
  const draft = () => ({ personas: personas().map(({ personaId: _, ...p }: any) => p), assumptions: [] }) as any;
  expect(new Set(acceptPersonas(draft(), false).personas.map((p) => p.personaId)).size).toBe(6);
  const five = draft(); five.personas.pop();
  expect(() => acceptPersonas(five, true)).toThrow(DraftRejected);
  const alike = draft(); for (const p of alike.personas) p.strategy = alike.personas[0].strategy;
  expect(() => acceptPersonas(alike, false)).toThrow(DraftRejected);
  expect(acceptPersonas(alike, true).personas).toHaveLength(6);
});

describe("送給模型的內容", () => {
  const text = loadPrompts().get("persona-generation")!.text, observation = json("contracts/examples/valid/model/observation.json"), png = Buffer.from("x");
  const inputs = { project_brief: "簡介 {{start_page_observation}} $& 密碼abc", start_page_observation: observation };
  test("只有系統提示與使用者範本，值以 JSON 編碼並遮蔽機密", () => {
    const request = buildRequest("persona-generation", text, inputs, png, (s) => s.replaceAll("密碼abc", "[已遮蔽]"));
    const sent = JSON.stringify(request);
    expect(sent).not.toMatch(/密碼abc|預期輸出|先試再說的新手/);
    const block = (request.messages[0]!.content as any[])[1].text as string;
    expect(block).toContain(JSON.stringify(observation));
    expect(block).toContain('"簡介 {{start_page_observation}} $& [已遮蔽]"'); // 使用者文字不會被當成範本
    expect(request.system).not.toContain("{{");
  });
  test("多給、少給或格式不符都拒絕", () => {
    for (const bad of [{ ...inputs, source_code: "x" }, { project_brief: "x" }, { ...inputs, start_page_observation: { ...observation, url: "x" } }])
      expect(() => buildRequest("persona-generation", text, bad, png, (s) => s)).toThrow();
  });
});
