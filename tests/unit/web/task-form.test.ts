import { expect, test } from "vitest";
import type { Task } from "../../../src/shared/generated/api.schema.d.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { normalizeUrl, summaryError, urlError } from "../../../src/web/pages/site-form.ts";
import { blankForm, errorKey, formOf, moveTask, newBoundary, newCriterion, readForm, removeTask, RULES } from "../../../src/web/pages/task-form.ts";
import { TASKS } from "../../fixtures/web/prep-data.ts";

const [a, b, c] = TASKS as [Task, Task, Task];
const valid = (tasks: unknown) => validator("api.schema.json#/$defs/saveTasksRequest")({ baseVersion: 1, tasks, resolvedReviewItemIds: [] });
const change = (task: Task, start: Partial<Task["startConditions"]>): Task => ({ ...task, startConditions: { ...task.startConditions, ...start } });

test("上限與預設值取自契約（決策 0005：無進展預設 4 次）", () => {
  expect(RULES).toMatchObject({ tasks: { min: 3, max: 5 }, maxActions: { min: 1, max: 200, initial: 30 }, noProgressLimit: { min: 2, max: 20, initial: 4 }, criteria: 5, boundaries: 10, requiredData: 10, availableData: 20, origins: 10, labels: 20 });
});

test("沒有修改就存回完全相同的任務，包含內容有換行的項目", () => {
  const tricky: Task = { ...b, availableData: ["第一行\n第二行", "書名"], stopBoundaries: [{ boundaryId: "bnd_x", description: "不可送出", blockedLabels: ["確認、送出", "付\n款"] }] };
  for (const task of [a, tricky, c]) expect(readForm(formOf(task), task)).toEqual({ task, errors: {} });
});

test("新增任務：填好必填欄位後符合契約", () => {
  const blank = blankForm("https://library.example/a?b=1", undefined);
  expect(Object.keys(readForm(blank).errors).sort()).toEqual(["criteria.0.description", "goal", "name"]);
  const filled = {
    ...blank, name: " 新任務 ", goal: "完成一件事", criteria: [{ ...blank.criteria[0]!, description: "看到結果" }, { ...newCriterion(), description: "網址正確", check: "url_contains" as const, expected: "done" }],
    availableData: "書名：甲\n\n 書名：乙 ", boundaries: [{ ...newBoundary(), description: "不可付款", labels: "付款\n付款\n確認" }],
  };
  const { task, errors } = readForm(filled);
  expect(errors).toEqual({});
  expect(task).toMatchObject({ name: "新任務", availableData: ["書名：甲", "書名：乙"], maxActions: 30, noProgressLimit: 4, allowedScope: { origins: ["https://library.example"] } });
  expect(task.stopBoundaries[0]!.blockedLabels).toEqual(["付款", "確認"]);
  expect(valid([a, b, task])).toBe(true);
});

test.each([
  ["maxActions", { maxActions: "500" }], ["maxActions", { maxActions: "0" }], ["maxActions", { maxActions: "1.5" }], ["maxActions", { maxActions: "" }], ["noProgressLimit", { noProgressLimit: "1" }], ["noProgressLimit", { noProgressLimit: "21" }],
  ["name", { name: "字".repeat(201) }], ["goal", { goal: "  " }], ["startUrl", { startUrl: "https://other.example/" }], ["startUrl", { startUrl: "library.example" }],
  ["origins", { origins: "" }], ["origins", { origins: "https://library.example/path" }], ["requiredData", { requiredData: Array.from({ length: 11 }, (_, i) => `第 ${i} 項`).join("\n") }], ["missing", { missing: "" }], ["scope", { scope: "" }],
])("不合格的 %s", (key, patch) => {
  expect(Object.keys(readForm({ ...formOf(a), ...patch }, a).errors)).toEqual([key]);
});

test("指定文字與停止邊界的內容不可空白；網站結尾的斜線自動去掉；不需登入時不留帳號", () => {
  const form = formOf(a);
  expect(Object.keys(readForm({ ...form, criteria: [{ ...form.criteria[0]!, expected: " " }], boundaries: [newBoundary()] }).errors)).toEqual(["criteria.0.expected", "boundaries.0.description", "boundaries.0.labels"]);
  expect(readForm({ ...form, origins: "https://library.example/" }).task.allowedScope.origins).toEqual(["https://library.example"]);
  expect(readForm({ ...form, credentialRef: "cred_x" }).task.startConditions.credentialRef).toBeNull();
  expect(readForm({ ...form, login: "logged_in", credentialRef: "cred_x" }).task.startConditions.credentialRef).toBe("cred_x");
});

test("移動：一般情況交換；會破壞先後或接續關係時不移動並說明", () => {
  const ids = (result: ReturnType<typeof moveTask>) => ("tasks" in result ? result.tasks.map((t) => t.taskId) : result.reason);
  expect(ids(moveTask(TASKS, 2, -1))).toEqual([a.taskId, c.taskId, b.taskId]);
  expect(ids(moveTask(TASKS, 0, 1))).toEqual([b.taskId, a.taskId, c.taskId]);
  const needs = [a, change(b, { prerequisiteTaskIds: [a.taskId] }), c];
  expect(ids(moveTask(needs, 1, -1))).toContain("要先完成");
  expect(ids(moveTask(needs, 0, 1))).toContain("要先完成");
  expect(ids(moveTask(needs, 1, 1))).toEqual([a.taskId, c.taskId, b.taskId]);
  const follows = [a, change(b, { session: "continue" }), c];
  for (const [from, step] of [[0, 1], [1, -1], [1, 1], [2, -1]] as const) expect(ids(moveTask(follows, from, step)), `${from} ${step}`).toContain("接續前一個任務");
});

test("刪除：修正其他任務的依賴並列出影響", () => {
  const four = [a, change(b, { session: "continue", prerequisiteTaskIds: [a.taskId] }), change(c, { prerequisiteTaskIds: [a.taskId, b.taskId] }), { ...c, taskId: "tsk_04" }];
  const { tasks, notes } = removeTask(four, a.taskId);
  expect(tasks.map((t) => [t.taskId, t.startConditions.session, t.startConditions.prerequisiteTaskIds])).toEqual([[b.taskId, "fresh", []], [c.taskId, "fresh", [b.taskId]], ["tsk_04", "fresh", []]]);
  expect(notes).toHaveLength(3);
  expect(removeTask(four, "tsk_04").notes).toEqual([]);
});

test("後端指出的欄位對應到表單", () => {
  expect(errorKey("/tasks/1/startConditions/startUrl", 1)).toBe("startUrl");
  expect(errorKey("/tasks/1/allowedScope/origins/0", 1)).toBe("origins");
  expect(errorKey("/tasks/0/startConditions/credentialRef", 1)).toBeNull();
  expect(errorKey("/tasks", 0)).toBeNull();
});

test("網址：整理成契約接受的寫法，不合格就說明", () => {
  const accepts = validator("common.schema.json#/$defs/httpUrl");
  for (const [input, output] of [[" https://library.example ", "https://library.example/"], ["http://127.0.0.1:4173/a?b=1#c", "http://127.0.0.1:4173/a?b=1#c"], ["https://圖書館.example/活動", null]] as const) {
    const url = normalizeUrl(input);
    expect(accepts(url), input).toBe(true);
    if (output) expect(url).toBe(output);
  }
  for (const input of ["library.example", "ftp://x.example", "https://user:pw@x.example/", "https://", "https://a b", "javascript:alert(1)"]) expect(urlError(input), input).toContain("http://");
  expect(summaryError("字".repeat(4001))).toContain("4,000");
  expect(summaryError("😀".repeat(4000))).toBeNull();
});
