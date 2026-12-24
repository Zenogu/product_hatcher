// 人設與任務說明書：版本、確認、失效、提醒與重啟。Claude 與瀏覽器都是假的。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import type { OpenPage } from "../../../src/server/prep/index.ts";
import { ROOT } from "../server/helpers.ts";
import { draft, personaDraft, start, taskDraft } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPage>());
vi.mock("../../../src/server/prep/open-page.ts", () => ({ openPage: open }));
beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-FAKE-PREP-TEST"); });

const { collector, personaSetRules, taskSpecRules }: Record<string, any> = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);

/** 用契約自己的規則檢查產品存下的內容。 */
function contractErrors(view: any): unknown[] {
  const c = collector();
  if (view.personaSet) personaSetRules(view.personaSet, c); else taskSpecRules(view.taskSpecification, c);
  return c.errors;
}
async function ready(tasks = taskDraft()) {
  const s = await start(open, [draft(personaDraft()), draft(tasks), draft(personaDraft("二"))]), id = await s.project(), at = `/projects/${id}`;
  await s.confirmedPersonas(id);
  const made = await s.call("POST", `${at}/task-spec/generate`, { baseVersion: null });
  expect(made.status).toBe(201);
  const personas = async () => (await s.call("GET", `${at}/persona-set`)).body, spec = async () => (await s.call("GET", `${at}/task-spec`)).body;
  const saveTasks = (list: any[], baseVersion: number, resolvedReviewItemIds: string[] = []) => s.call("PUT", `${at}/task-spec`, { baseVersion, tasks: list, resolvedReviewItemIds });
  return { s, id, at, made: made.body, personas, spec, saveTasks };
}

test("完整流程：產生 → 確認 → 產生 → 確認，符合契約規則，重啟後相同", async () => {
  const { s, id, made, personas, spec } = await ready();
  expect(made.taskSpecification).toMatchObject({ version: 1, status: "draft", personaSetVersion: 1, tasks: [{ startConditions: { startUrl: "https://library.example/" }, allowedScope: { origins: ["https://library.example"] } }, {}, {}] });
  expect(await s.confirm(id, "task-spec")).toMatchObject({ status: 200, body: { taskSpecification: { status: "confirmed" } } });
  const before = [await personas(), await spec()];
  expect(before.flatMap(contractErrors)).toEqual([]);
  expect((await s.confirm(id, "task-spec")).body).toEqual(before[1]); // 重複確認結果相同
  await s.restart();
  expect([await personas(), await spec()]).toEqual(before);
});

test("確認要核對版本與雜湊", async () => {
  const s = await start(open), id = await s.project(), at = `/projects/${id}/persona-set`;
  const { body: view } = await s.call("POST", `${at}/generate`, { baseVersion: null });
  const renamed = view.personaSet.personas.map((p: any, i: number) => (i ? p : { ...p, name: "改過" }));
  expect((await s.call("PUT", at, { baseVersion: 1, personas: renamed })).body.personaSet).toMatchObject({ version: 1, status: "draft" }); // 草稿同版覆寫
  expect(await s.call("POST", `${at}/confirm`, { version: 1, contentSha256: view.contentSha256 })).toMatchObject({ status: 409, code: "version_conflict" });
  expect(await s.call("POST", `${at}/confirm`, { version: 2, contentSha256: view.contentSha256 })).toMatchObject({ code: "version_conflict" });
  expect((await s.confirm(id, "persona-set")).status).toBe(200);
});

test("太相似可以存草稿但不能確認；不能增減人設", async () => {
  const s = await start(open), id = await s.project(), at = `/projects/${id}/persona-set`;
  const { personas } = (await s.call("POST", `${at}/generate`, { baseVersion: null })).body.personaSet;
  const alike = personas.map((p: any) => ({ ...p, strategy: personas[0].strategy }));
  expect((await s.call("PUT", at, { baseVersion: 1, personas: alike })).body.diversityCheck.passed).toBe(false);
  expect(await s.confirm(id, "persona-set")).toMatchObject({ status: 400, code: "validation_failed" });
  expect(await s.call("PUT", at, { baseVersion: 1, personas: personas.slice(1) })).toMatchObject({ status: 400 });
  expect(await s.call("PUT", at, { baseVersion: 1, personas: [...personas.slice(1), personas[1]] })).toMatchObject({ status: 400 });
  expect(await s.call("PUT", at, { baseVersion: 1, personas: [...personas.slice(1), { ...personas[0], personaId: "per_new" }] })).toMatchObject({ status: 400 });
});

test("修改已確認的人設：舊版 superseded，任務要重新確認；沿用任務後再確認", async () => {
  const { s, id, at, personas, spec, saveTasks } = await ready();
  await s.confirm(id, "task-spec");
  const { personaSet } = await personas();
  expect((await s.call("PUT", `${at}/persona-set`, { baseVersion: 1, personas: personaSet.personas })).body.personaSet).toMatchObject({ version: 2, status: "draft", confirmation: null });
  expect(JSON.parse(readFileSync(join(s.config.dataDir, "projects", id, "persona-sets", "v1.json"), "utf8")).status).toBe("superseded");
  const stale = await spec(), { tasks } = stale.taskSpecification;
  expect(stale.taskSpecification).toMatchObject({ version: 1, status: "needs_review" });
  expect(contractErrors(stale)).toEqual([]);
  expect(await saveTasks(tasks, 1)).toMatchObject({ code: "persona_set_not_confirmed" });
  expect(await s.confirm(id, "task-spec")).toMatchObject({ code: "persona_set_not_confirmed" });
  expect(await s.call("POST", `${at}/task-spec/generate`, { baseVersion: 1 })).toMatchObject({ code: "persona_set_not_confirmed" });
  await s.confirm(id, "persona-set");
  expect(await s.confirm(id, "task-spec")).toMatchObject({ code: "task_spec_needs_review" });
  expect((await saveTasks(tasks, 1)).body.taskSpecification).toMatchObject({ version: 2, status: "draft", personaSetVersion: 2, tasks });
  expect((await s.confirm(id, "task-spec")).status).toBe(200);
});

test("專案改變：人設變成內容相同的新草稿，任務 needs_review；改名不影響", async () => {
  const { s, id, at, personas, spec } = await ready();
  await s.confirm(id, "task-spec");
  const before = await personas();
  await s.call("PUT", `${at}/name`, { name: "新名字" });
  expect(await personas()).toEqual(before);
  expect((await spec()).taskSpecification.status).toBe("confirmed");
  await s.call("PATCH", at, { baseVersion: 1, summary: "新簡介" });
  expect((await personas()).personaSet).toMatchObject({ version: 2, projectVersion: 2, status: "draft", personas: before.personaSet.personas });
  expect((await spec()).taskSpecification.status).toBe("needs_review");
});

test("改到一半中斷：下次開啟自動補完", async () => {
  const { s, id, personas, spec } = await ready();
  await s.confirm(id, "task-spec");
  await s.app().close();
  // 只寫完 project.json 就當掉的狀態。
  const file = join(s.config.dataDir, "projects", id, "project.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: 2, summary: "新簡介" }));
  await s.restart();
  expect((await spec()).taskSpecification.status).toBe("needs_review");
  expect((await personas()).personaSet).toMatchObject({ version: 2, status: "draft", projectVersion: 2 });
  expect(JSON.parse(readFileSync(join(s.config.dataDir, "projects", id, "persona-sets", "v1.json"), "utf8")).status).toBe("superseded");
});

test("需要登入：沒選帳號可存草稿、不可確認；選好後可以；帳號刪除後不可", async () => {
  const { s, id, at, made, personas, saveTasks } = await ready(taskDraft((t) => { t[0].login = "logged_in"; }));
  expect(made.taskSpecification.reviewItems).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "missing_credential", source: "program" }), expect.objectContaining({ kind: "missing_condition", source: "model" })]));
  expect(contractErrors(made)).toEqual([]);
  expect(await s.confirm(id, "task-spec")).toMatchObject({ status: 409, code: "credential_missing" });

  const { credentialRef } = (await s.call("POST", "/credentials", { label: "讀者", username: "FAKE-USER-1", password: "FAKE-PASS-1" })).body;
  const tasks = made.taskSpecification.tasks.map((t: any, i: number) => (i ? t : { ...t, startConditions: { ...t.startConditions, credentialRef } }));
  expect(await saveTasks(tasks, 1)).toMatchObject({ status: 400 }); // 還沒加入專案的登入條件
  await s.call("PATCH", at, { baseVersion: 1, accessConditions: [{ kind: "login", description: "一般讀者", credentialRef }] });
  expect((await personas()).personaSet.version).toBe(2);
  await s.confirm(id, "persona-set");
  const saved = (await saveTasks(tasks, 1)).body;
  expect(saved.taskSpecification.reviewItems.some((x: any) => x.kind === "missing_credential")).toBe(false);
  expect(contractErrors(saved)).toEqual([]);
  await s.call("DELETE", `/credentials/${credentialRef}`);
  expect(await s.confirm(id, "task-spec")).toMatchObject({ code: "credential_missing" });
}, 30_000);

test("任務 3～5 個；處理過的提醒移除，程式提醒重新計算", async () => {
  const { made, saveTasks } = await ready(), { tasks, reviewItems } = made.taskSpecification;
  expect(await saveTasks(tasks.slice(1), 1)).toMatchObject({ status: 400 });
  expect(await saveTasks([...tasks, ...tasks], 1)).toMatchObject({ status: 400 });
  // 「開放時間」是起始頁觀察中的連結文字。
  const leaking = tasks.map((t: any, i: number) => (i ? t : { ...t, goal: "找到開放時間" }));
  const saved = (await saveTasks(leaking, 1, [reviewItems[0].reviewItemId])).body;
  const items = (view: any) => view.taskSpecification.reviewItems.filter((x: any) => x.kind !== "strategy_limit_conflict");
  expect(items(saved)).toMatchObject([{ kind: "leak_risk", source: "program", taskId: tasks[0].taskId }]);
  expect(items((await saveTasks(tasks, 1)).body)).toEqual([]);
});

test("重新產生要帶目前版本，成功後取代；兩個確認同時送出結果一致", async () => {
  const { s, id, at, personas, spec } = await ready();
  expect(await s.call("POST", `${at}/persona-set/generate`, { baseVersion: null })).toMatchObject({ code: "version_conflict" });
  expect(await s.call("POST", `${at}/persona-set/generate`, { baseVersion: 9 })).toMatchObject({ code: "version_conflict" });
  expect((await Promise.all([1, 2].map(() => s.confirm(id, "task-spec")))).map((r) => r.status)).toEqual([200, 200]);
  const old = (await personas()).personaSet;
  expect((await s.call("POST", `${at}/persona-set/generate`, { baseVersion: 1 })).body.personaSet).toMatchObject({ version: 2, status: "draft", personaSetId: old.personaSetId });
  expect((await spec()).taskSpecification.status).toBe("needs_review");
});
