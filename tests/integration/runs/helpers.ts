// 整輪測試共用：真正的後端與臨時埠、暫存資料夾、只在本機的假 Claude，以及照劇本換畫面的假瀏覽器。沒有使用真實 Claude。
import { mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import { buildApp } from "../../../src/server/app.ts";
import type { createTaskBrowser, TaskBrowser, ToolCall } from "../../../src/server/browser/index.ts";
import { loadConfig } from "../../../src/server/config.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { taskSpecContentHash } from "../../../src/shared/derive.ts";
import type { RunView } from "../../../src/shared/generated/api.schema.d.ts";
import type { RunEvent } from "../../../src/shared/generated/run-event.schema.d.ts";
import type { Task } from "../../../src/shared/generated/task-specification.schema.d.ts";
import { fakeBrowser, type Script } from "../runner/fake-browser.ts";
import { example, fakeClaude, message, ROOT, tempDir } from "../server/helpers.ts";

export const PROJECT = "prj_demo", ORIGIN = "http://127.0.0.1:4173";
export const PERSONAS: { personaId: string; name: string }[] = example("persona-set.confirmed.json").personas;
const rules: any = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);

// ---- 假 Claude ----
export type Turn = { turn: number; body: any; elements: { elementId: string; role: string; visibleLabel: string | null }[]; persona: string; goal: string };
type Raw = (response: ServerResponse) => void;
export type Reply = ToolCall | Raw;
export const look: ToolCall = { name: "wait_and_observe", input: { reason: "先看畫面" } };
export const done: ToolCall = { name: "finish_task", input: { claim: "completed", explanation: "畫面上看到了" } };
export const click = ({ elements }: Turn, label = "開始"): ToolCall => ({ name: "click", input: { elementId: elements.find((e) => e.visibleLabel === label)!.elementId, x: null, y: null, clickCount: 1, reason: `按「${label}」` } });
/** 看畫面 → 按「開始」→ 回報完成。 */
export const normal = (t: Turn): Reply => (t.turn === 1 ? look : t.turn === 2 ? click(t) : done);
export const says = (value: unknown): Raw => (response) => message("end_turn", [{ type: "text", text: JSON.stringify(value) }])(response, null as never);
export type Brain = { decide?: (turn: Turn) => Reply | Promise<Reply>; judge?: (body: any) => Raw; analyze?: () => Raw | Promise<Raw> };

export async function brainServer({ decide = normal, judge, analyze = () => says({ issues: [], observations: [] }) }: Brain) {
  const decisions: Turn[] = [], failures: unknown[] = [], count = { judgments: 0, analyses: 0 };
  const server = await fakeClaude([(response, { body }) => {
    void (async () => {
      if (body.tools) {
        const turn = body.messages.filter((m: any) => m.role === "assistant").length + 1, text = JSON.stringify([body.system, body.messages[0]]);
        const results = body.messages.slice(1).filter((m: any) => m.role === "user").map((m: any) => JSON.parse(m.content[0].content[0].text));
        const seen: Turn = { turn, body, elements: results.findLast((r: any) => r.observation)?.observation.elements ?? [], persona: PERSONAS.find((p) => text.includes(p.name))!.personaId, goal: text };
        decisions.push(seen);
        const answer = await decide(seen);
        if (typeof answer === "function") return answer(response);
        return message("tool_use", [{ type: "tool_use", id: `toolu_${decisions.length}`, name: answer.name, input: answer.input }])(response, null as never);
      }
      if (JSON.stringify(body.output_config.format.schema).includes("blockedRationale")) { count.judgments++; if (!judge) throw new Error("不應該送出判定請求"); return judge(body)(response); }
      count.analyses++;
      (await analyze())(response);
    })().catch((error) => { failures.push(error); response.destroy(); });
  }]);
  return { ...server, decisions, failures, count };
}

// ---- 資料 ----
export type TaskChange = Omit<Partial<Task>, "startConditions"> & { startConditions?: Partial<Task["startConditions"]> };
export function taskSpec(changes: TaskChange[] = [], origin = ORIGIN) {
  const spec = example("task-specification.confirmed.json");
  spec.tasks.forEach((t: any, i: number) => {
    const { startConditions, ...rest } = changes[i] ?? {};
    Object.assign(t, { maxActions: 30, noProgressLimit: 4, successCriteria: [{ criterionId: `crt_${i}`, description: "畫面顯示答案", check: "visible_text", expected: "答案" }], ...rest });
    t.allowedScope.origins = [origin];
    Object.assign(t.startConditions, { startUrl: `${origin}/`, requiredData: [], ...startConditions });
  });
  spec.reviewItems = [];
  spec.confirmation.contentSha256 = taskSpecContentHash(spec);
  return spec;
}
async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((go) => server.once("listening", go));
  const { port } = server.address() as AddressInfo;
  await new Promise((go) => server.close(go));
  return port;
}

/** 每次開新的假瀏覽器，畫面都帶有自己的編號，用來確認人設之間沒有共用。 */
export const pages = (n: number): Script => ({ origin: ORIGIN, first: { text: `首頁 瀏覽器${n}號`, elements: [["button", "開始"]] }, act: () => ({ to: { text: `答案 瀏覽器${n}號`, path: "/done" } }) });
type Launch = ReturnType<typeof vi.fn<typeof createTaskBrowser>>;
export type StartOptions = Brain & { tasks?: TaskChange[]; origin?: string; home?: string; script?: (n: number) => Script; open?: typeof createTaskBrowser; seed?: (put: (path: string, value: unknown) => void, data: string) => void };

export async function start(launch: Launch, { tasks, origin = ORIGIN, home = "/", script = pages, open, seed, ...brain }: StartOptions = {}) {
  const dir = tempDir(), data = join(dir, "data"), claude = await brainServer(brain), log: string[] = [], browsers: ReturnType<typeof fakeBrowser>[] = [];
  launch.mockReset().mockImplementation(open ?? (async () => { const fake = fakeBrowser(script(browsers.length + 1)); browsers.push(fake); return fake.browser as TaskBrowser; }));
  const put = (path: string, value: unknown) => { mkdirSync(dirname(join(data, path)), { recursive: true }); writeFileSync(join(data, path), JSON.stringify(value)); };
  put(`projects/${PROJECT}/project.json`, { ...example("project.json"), url: `${origin}${home}` });
  put(`projects/${PROJECT}/persona-sets/v1.json`, example("persona-set.confirmed.json"));
  put(`projects/${PROJECT}/task-specs/v1.json`, taskSpec(tasks, origin));
  seed?.(put, data);
  const port = await freePort(), config = { ...loadConfig({ UXT_PORT: String(port), UXT_DATA_DIR: data, UXT_SECRETS_DIR: join(dir, "secrets") }), modelBaseUrl: claude.url };
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key-not-real");
  const build = async () => { const made = await buildApp({ config, webRoot: dir, logStream: { write: (line) => { log.push(line); } } }); await made.listen({ host: "127.0.0.1", port }); return made; };
  let app = await build();
  onTestFinished(async () => { await app.close(); vi.unstubAllEnvs(); });
  const base = `http://127.0.0.1:${port}`;

  async function call(method: "GET" | "POST" | "HEAD", url: string, payload?: object) {
    const response = await fetch(`${base}/api/v1${url}`, { method, headers: { origin: base, "x-uxt-request": "1", ...(payload && { "content-type": "application/json" }) }, ...(payload && { body: JSON.stringify(payload) }) });
    const body = method !== "HEAD" && response.headers.get("content-type")?.startsWith("application/json") ? await response.json() as any : null;
    if (response.status >= 400 && body) expect(validator("error.schema.json")(body)).toBe(true);
    return { status: response.status, body, code: body?.error?.code as string | undefined };
  }
  const request = (over: object = {}) => ({ projectId: PROJECT, target: { kind: "project_url" }, personaSetVersion: 1, taskSpecVersion: 1, limits: null, baseRunId: null, ...over });
  async function create(over: object = {}): Promise<string> {
    const made = await call("POST", "/runs", request(over));
    expect(made.status, `${JSON.stringify(made.body)}\n${log.filter((l) => l.includes('"err"')).join('')}`).toBe(201);
    return made.body.run.runId;
  }
  const get = async (runId: string): Promise<RunView> => { const r = await call("GET", `/runs/${runId}`); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
  const until = (runId: string, test: (view: RunView) => unknown, timeout = 50_000) => vi.waitUntil(async () => { if (claude.failures.length) throw claude.failures[0]; const view = await get(runId); if (!test(view)) return false; return view; }, { timeout, interval: 15 }) as Promise<RunView>;
  const ended = (runId: string, timeout?: number) => until(runId, (v) => ["stopped", "completed", "failed"].includes(v.run.status), timeout);

  /** 開啟 SSE；events 依收到的順序。 */
  async function listen(runId: string, { after, lastEventId }: { after?: number; lastEventId?: number } = {}) {
    const abort = new AbortController(), events: RunEvent[] = [], raw: string[] = [];
    const response = await fetch(`${base}/api/v1/runs/${runId}/events${after === undefined ? "" : `?after=${after}`}`, { signal: abort.signal, headers: lastEventId === undefined ? {} : { "last-event-id": String(lastEventId) } });
    const state = { closed: false };
    if (response.ok) void (async () => {
      let rest = "";
      for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        const parts = (rest + chunk).split("\n\n");
        rest = parts.pop()!;
        for (const part of parts.filter((p) => !p.startsWith(":"))) {
          const [id, type, text] = part.split("\n") as [string, string, string], event = JSON.parse(text.slice("data: ".length)) as RunEvent;
          raw.push(part);
          expect([id, type]).toEqual([`id: ${event.eventSeq}`, `event: ${event.type}`]);
          events.push(event);
        }
      }
    })().catch(() => {}).finally(() => { state.closed = true; });
    const close = () => abort.abort();
    onTestFinished(close);
    return { response, events, state, close, until: (seq: number) => vi.waitFor(() => { if ((events.at(-1)?.eventSeq ?? 0) < seq) throw new Error("事件還沒到"); }, { timeout: 50_000, interval: 10 }) };
  }
  const path = (runId: string, file: string) => join(data, "runs", runId, file);
  const saved = (runId: string): RunEvent[] => readFileSync(path(runId, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  /** 用契約的跨檔規則（R01～R23）檢查整份報告與事件，回傳違反的項目。 */
  async function violations(runId: string): Promise<unknown[]> {
    const report = await call("GET", `/runs/${runId}/report`), c = rules.collector();
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    rules.bundleRules(report.body, c);
    rules.eventRules(saved(runId), c);
    if (claude.failures.length) throw claude.failures[0];
    return c.errors;
  }
  return {
    data, port, put, claude, browsers, log: () => log.join(""), call, request, create, get, until, ended, listen, saved, violations, path,
    close: () => app.close(), restart: async () => { await app.close(); app = await build(); },
    runFolders: () => { try { return readdirSync(join(data, "runs")); } catch { return []; } },
    /** 讓事件檔無法寫入，像磁碟出錯；回傳恢復的函式。 */
    breakDisk(runId: string) {
      const file = path(runId, "events.jsonl");
      renameSync(file, `${file}.kept`);
      mkdirSync(file);
      return () => { rmdirSync(file); renameSync(`${file}.kept`, file); };
    },
  };
}
export type World = Awaited<ReturnType<typeof start>>;
export const statuses = (view: Pick<RunView, "attempts">) => (view.attempts as { scheduleStatus: string }[]).map((a) => a.scheduleStatus);
export const tally = (view: Pick<RunView, "attempts">) => { const out: Record<string, number> = {}; for (const s of statuses(view)) out[s] = (out[s] ?? 0) + 1; return out; };
/** 一直等到放行；用來停在指定的階段。 */
export function gate() {
  let open = () => {}, reached = () => {};
  const waiting = new Promise<void>((go) => { open = go; }), arrived = new Promise<void>((go) => { reached = go; });
  return { open: () => open(), arrived, async wait() { reached(); await waiting; } };
}
