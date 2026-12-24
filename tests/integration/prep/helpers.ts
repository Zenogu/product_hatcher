// 準備階段測試共用：真正的後端與暫存資料夾、本機假 Claude、假的瀏覽器函式。
import { join } from "node:path";
import { expect, onTestFinished, type vi } from "vitest";
import { buildApp } from "../../../src/server/app.ts";
import { loadConfig } from "../../../src/server/config.ts";
import type { OpenedPage, OpenPage } from "../../../src/server/prep/index.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { example, fakeClaude, message, tempDir } from "../server/helpers.ts";

export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
export const SITE = "https://library.example/";
export const page = (status: OpenedPage["access"]["status"] = "reachable", over: Partial<OpenedPage> = {}): OpenedPage => ({
  access: { status, checkedAt: "2026-12-24T02:00:05Z", finalUrl: SITE, message: "測試用" },
  observation: example("model/observation.json"), screenshot: PNG, ...over,
});

export const personaDraft = (tag = "") => ({
  personas: example("persona-set.confirmed.json").personas.map(({ personaId: _, name, ...p }: any) => ({ ...p, name: name + tag })), assumptions: ["假設一般訪客"],
});
export const taskDraft = (change: (tasks: any[]) => void = () => {}) => {
  const tasks = [1, 2, 3].map((n) => ({
    name: `任務${n}`, goal: `完成第 ${n} 件事`, availableData: [], session: "fresh", login: "not_required", requiredData: [], prerequisiteTaskNumbers: [],
    successCriteria: [{ description: "看到結果", check: "semantic", expected: null }], allowedScopeDescription: "網站內", stopBoundaries: [], missingConditionHandling: "標示條件不足",
  }));
  change(tasks);
  return { tasks, missingConditions: [{ taskNumber: 1, condition: "沒有借閱紀錄", neededFromUser: "一筆借閱紀錄" }], leakRisks: [] };
};
export const draft = (value: unknown) => message("end_turn", [{ type: "text", text: JSON.stringify(value) }]);

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
type Handlers = Parameters<typeof fakeClaude>[0];

/** open 是各測試檔以 vi.mock 換掉的瀏覽器函式。 */
export async function start(open: ReturnType<typeof vi.fn<OpenPage>>, handlers: Handlers = [draft(personaDraft())], dir = tempDir()) {
  open.mockReset().mockResolvedValue(page());
  const claude = await fakeClaude(handlers), log: string[] = [];
  const config = { ...loadConfig({ UXT_DATA_DIR: join(dir, "data"), UXT_SECRETS_DIR: join(dir, "secrets") }), modelBaseUrl: claude.url };
  let app = await buildApp({ config, logStream: { write: (line) => { log.push(line); } } });
  onTestFinished(() => app.close());
  const host = `127.0.0.1:${config.port}`, headers = { host, origin: `http://${host}`, "x-uxt-request": "1" };
  const call = async (method: Method, url: string, payload?: object) => {
    const response = await app.inject({ method, url: `/api/v1${url}`, headers, ...(payload && { payload }) });
    const body = response.headers["content-type"]?.toString().startsWith("application/json") ? response.json() : response.rawPayload;
    if (response.statusCode >= 400) expect(validator("error.schema.json")(body)).toBe(true);
    return { status: response.statusCode, body, code: body?.error?.code as string | undefined };
  };
  const project = async (over: object = {}) => (await call("POST", "/projects", { url: SITE, summary: "社區圖書館", ...over })).body.projectId as string;
  /** 產生並確認人設。 */
  const confirmedPersonas = async (id: string) => {
    const made = await call("POST", `/projects/${id}/persona-set/generate`, { baseVersion: null });
    expect(made.status).toBe(201);
    return confirm(id, "persona-set");
  };
  const confirm = async (id: string, kind: "persona-set" | "task-spec") => {
    const { body } = await call("GET", `/projects/${id}/${kind}`);
    return call("POST", `/projects/${id}/${kind}/confirm`, { version: (body.personaSet ?? body.taskSpecification).version, contentSha256: body.contentSha256 });
  };
  return {
    dir, claude, config, call, project, confirm, confirmedPersonas, log: () => log.join(""), app: () => app,
    restart: async () => { await app.close(); app = await buildApp({ config }); },
  };
}
