// 產生人設與任務：送出的內容、失敗、重複送出、並行編輯與停止服務。
import { beforeEach, expect, test, vi } from "vitest";
import type { OpenPage } from "../../../src/server/prep/index.ts";
import { failure, message, type Seen } from "../server/helpers.ts";
import { draft, page, personaDraft, start, taskDraft } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPage>());
vi.mock("../../../src/server/prep/open-page.ts", () => ({ openPage: open }));
beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-FAKE-PREP-TEST"); });

type Handler = ReturnType<typeof draft>;
/** 等測試放行才回覆的假 Claude。 */
function held(reply: Handler) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const handler: Handler = (response, seen) => { void gate.then(() => reply(response, seen)); };
  return { handler, release };
}
const textOf = (seen: Seen) => seen.body.messages[0].content[1].text as string;

test("只送契約允許的輸入：不含網址、專案名稱、說明文字與識別碼", async () => {
  const s = await start(open, [draft(personaDraft()), draft(taskDraft())]), id = await s.project({ name: "不可送出的名稱" }), at = `/projects/${id}`;
  await s.call("PATCH", at, { baseVersion: 1, accessConditions: [{ kind: "test_data", description: "有一筆借閱紀錄", credentialRef: null }] });
  await s.confirmedPersonas(id);
  await s.call("POST", `${at}/task-spec/generate`, { baseVersion: null });
  const [first, second] = s.claude.requests as [Seen, Seen];
  for (const { body } of [first, second]) {
    expect(body).toMatchObject({ max_tokens: 16000, output_config: { effort: "high", format: { type: "json_schema" } }, messages: [{ content: [{ type: "image" }, { type: "text" }] }] });
    expect(body.tools).toBeUndefined();
    expect(JSON.stringify(body)).not.toMatch(/library\.example|不可送出的名稱|prj_|per_|strategySummary":"/);
  }
  expect(textOf(first)).toContain("社區圖書館");
  expect(textOf(first)).not.toContain("有一筆借閱紀錄");
  expect(textOf(second)).toContain('["有一筆借閱紀錄"]');
});

test("不合格的回覆重送，仍不合格就回錯誤且不留下內容", async () => {
  const five = personaDraft(); five.personas.pop();
  const s = await start(open, [draft(five), message("end_turn", [{ type: "text", text: "{" }]), draft(personaDraft())]), at = `/projects/${await s.project()}/persona-set`;
  expect((await s.call("POST", `${at}/generate`, { baseVersion: null })).status).toBe(201);
  expect(s.claude.requests).toHaveLength(3);
  expect(s.claude.requests[1]!.body).toEqual(s.claude.requests[0]!.body); // 原樣重送，不夾帶錯誤內容

  const bad = await start(open, [draft(five)]), path = `/projects/${await bad.project()}/persona-set`;
  expect(await bad.call("POST", `${path}/generate`, { baseVersion: null })).toMatchObject({ status: 502, code: "model_output_invalid" });
  expect(bad.claude.requests).toHaveLength(3);
  expect(await bad.call("GET", path)).toMatchObject({ code: "not_found" });
});

test.each([
  ["額度用完", failure(402, "billing_error"), "model_quota_exceeded", 1],
  ["金鑰被拒", failure(401, "authentication_error"), "api_key_rejected", 1],
  ["拒答", message("refusal"), "model_output_invalid", 1],
  ["輸出被截斷", message("max_tokens"), "model_output_invalid", 3],
  ["服務中斷", failure(500, "api_error"), "model_unavailable", 3],
] as const)("模型失敗（%s）保留原版本", async (_, handler, code, requests) => {
  const s = await start(open, [draft(personaDraft()), handler]), at = `/projects/${await s.project()}/persona-set`;
  const { body: before } = await s.call("POST", `${at}/generate`, { baseVersion: null });
  expect((await s.call("POST", `${at}/generate`, { baseVersion: 1 })).code).toBe(code);
  expect(s.claude.requests).toHaveLength(1 + requests);
  expect((await s.call("GET", at)).body).toEqual(before);
});

test("沒有金鑰就不開瀏覽器；網站打不開就不呼叫 Claude，並更新檢查結果", async () => {
  const s = await start(open), id = await s.project(), generate = () => s.call("POST", `/projects/${id}/persona-set/generate`, { baseVersion: null });
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  expect((await generate()).code).toBe("api_key_missing");
  expect(open).not.toHaveBeenCalled();
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-FAKE-PREP-TEST");
  for (const [status, code] of [["unreachable", "site_unreachable"], ["login_required", "login_required"], ["access_denied", "access_denied"], ["human_verification_required", "human_verification_required"]] as const) {
    open.mockResolvedValue(page(status));
    expect(await generate()).toMatchObject({ status: 422, code });
    expect((await s.call("GET", `/projects/${id}`)).body.accessCheck.status).toBe(status);
  }
  expect(s.claude.requests).toHaveLength(0);
});

test("重複送出沿用同一次；不同專案各自進行", async () => {
  const wait = held(draft(personaDraft())), s = await start(open, [wait.handler]), a = await s.project(), b = await s.project();
  const generate = (id: string) => s.call("POST", `/projects/${id}/persona-set/generate`, { baseVersion: null });
  const all = Promise.all([generate(a), generate(a), generate(b)]);
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(2));
  expect(await s.call("GET", `/projects/${a}/persona-set`)).toMatchObject({ code: "not_found" }); // 等待時其他請求不會卡住
  wait.release();
  const [first, again, other] = await all;
  expect(again).toEqual(first);
  expect(other!.body.personaSet.projectId).toBe(b);
  expect(s.claude.requests).toHaveLength(2);
});

test("產生期間編輯草稿：保留使用者的修改；改完再產生會取消舊的那次", async () => {
  const wait = held(draft(personaDraft("舊"))), s = await start(open, [draft(personaDraft()), wait.handler, draft(personaDraft("新"))]), at = `/projects/${await s.project()}/persona-set`;
  const { personas } = (await s.call("POST", `${at}/generate`, { baseVersion: null })).body.personaSet;
  const old = s.call("POST", `${at}/generate`, { baseVersion: 1 });
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(2));
  await s.call("PUT", at, { baseVersion: 1, personas: personas.map((p: any) => ({ ...p, goal: "我改的目標" })) });
  const fresh = await s.call("POST", `${at}/generate`, { baseVersion: 1 });
  expect(await old).toMatchObject({ status: 409, code: "version_conflict" }); // 不必等 Claude 回覆
  expect(fresh.body.personaSet).toMatchObject({ version: 2 });
  expect(fresh.body.personaSet.personas[0].name).toContain("新");
  wait.release();
});

test.each([["編輯", false], ["確認", true]] as const)("產生期間%s，完成後不覆蓋", async (_, confirming) => {
  const wait = held(draft(personaDraft("新"))), s = await start(open, [draft(personaDraft()), wait.handler]), id = await s.project(), at = `/projects/${id}/persona-set`;
  const { personas } = (await s.call("POST", `${at}/generate`, { baseVersion: null })).body.personaSet;
  const pending = s.call("POST", `${at}/generate`, { baseVersion: 1 });
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(2));
  if (confirming) await s.confirm(id, "persona-set"); else await s.call("PUT", at, { baseVersion: 1, personas: [...personas].reverse() });
  const { body: mine } = await s.call("GET", at);
  wait.release();
  expect(await pending).toMatchObject({ code: "version_conflict" });
  expect((await s.call("GET", at)).body).toEqual(mine);
});

test("停止服務會取消進行中的產生，很快結束，重啟後沒有半成品且可以再產生", async () => {
  const s = await start(open, [() => {}, draft(personaDraft())]), at = `/projects/${await s.project()}/persona-set`;
  const pending = s.call("POST", `${at}/generate`, { baseVersion: null }).catch(() => null);
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(1));
  const started = performance.now();
  await s.restart();
  expect(performance.now() - started).toBeLessThan(5000);
  await pending;
  expect(await s.call("GET", at)).toMatchObject({ code: "not_found" });
  expect((await s.call("POST", `${at}/generate`, { baseVersion: null })).status).toBe(201);
});

test("檢查網址時停止服務，瀏覽器收到取消", async () => {
  const s = await start(open), id = await s.project();
  let cancelled = false;
  open.mockImplementation((_, { signal }) => new Promise((__, reject) => { signal!.addEventListener("abort", () => { cancelled = true; reject(new Error("interrupted")); }); }));
  const pending = s.call("POST", `/projects/${id}/access-check`).catch(() => null);
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  await s.app().close();
  await pending;
  expect(cancelled).toBe(true);
});
