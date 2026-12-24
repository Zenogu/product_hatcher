// 整合驗收共用：在乾淨的環境變數下啟動產品、照示範站預期步驟操作的假 Claude、機密搜尋與殘留程序檢查。沒有使用真實 Claude。
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadExpected, type Case, type Expectation, type Step } from "../../demo-site/expected/index.ts";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
/** 要驗收的產品資料夾；驗收「乾淨複本」時用 UXT_ACCEPT_ROOT 指定。測試程式與示範站仍用這份 repo。 */
export const ROOT = process.env.UXT_ACCEPT_ROOT || REPO;
const BROWSERS = process.env.UXT_ACCEPT_BROWSERS || process.env.PLAYWRIGHT_BROWSERS_PATH || join(process.env.LOCALAPPDATA!, "ms-playwright");
export const KEY = "sk-ant-FAKE-ACCEPT-KEY-7Q2M9X", wait = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });
export const expected = new Map(loadExpected().map((e) => [e.scenario, e]));
const example = (path: string) => JSON.parse(readFileSync(new URL(`../../contracts/examples/valid/${path}`, import.meta.url), "utf8"));
const PERSONAS: { personaId: string; name: string }[] = example("persona-set.confirmed.json").personas;

// ---- 假 Claude ----
type Element = { elementId: string; role: string; box: { x: number; y: number; width: number; height: number } };
type Call = { name: string; input: object };
export type Mode = "ok" | "rejected" | "quota";
type Kind = "decision" | "judgment" | "analysis" | "plan" | "edits" | "personas" | "tasks";
const reason = "依畫面操作", look: Call = { name: "wait_and_observe", input: { reason } };
const finish = (claim: string): Call => ({ name: "finish_task", input: { claim, explanation: "依目前畫面判斷" } });
const CLAIMS: Record<string, string> = { persona_claimed_completed: "completed", persona_gave_up: "gave_up", persona_reported_blocked: "blocked" };

/** 一個預期步驟 → 一到兩次工具呼叫；目標只從模型看得到的元素中，用預期座標找。 */
function calls(step: Step): ((seen: Element[]) => Call)[] {
  const at = (seen: Element[]) => seen.find(({ box: b }) => step.point && step.point.x >= b.x && step.point.x <= b.x + b.width && step.point.y >= b.y && step.point.y <= b.y + b.height)?.elementId ?? null;
  const click = (seen: Element[]): Call => { const elementId = at(seen); return { name: "click", input: { elementId, x: elementId ? null : step.point!.x, y: elementId ? null : step.point!.y, clickCount: 1, reason } }; };
  if (step.action === "scroll") return [() => ({ name: "scroll", input: { elementId: null, direction: "down", amountPx: step.deltaY, reason } })];
  if (step.action === "type") return [(seen) => ({ name: "type_text", input: { elementId: at(seen), text: step.text, credentialField: null, clearFirst: true, reason } })];
  if (step.action === "select") return [click, (seen) => ({ name: "select_option", input: { elementId: seen.find((e) => e.role === "select")!.elementId, optionLabel: step.text, reason } })];
  return [click];
}
/** 提示把每份資料放在單獨一行 JSON。 */
const rows = (text: string, firstKey: string): any[] => JSON.parse(text.split("\n").find((line) => line.startsWith(`[{"${firstKey}"`)) ?? "[]");
const idsIn = (text: string, name: string) => [...new Set([...text.matchAll(new RegExp(`"${name}":"([\\w-]+)"`, "g"))].map((m) => m[1]!))];
const plain = (text: string) => text.replace(/\s+/g, "");

/** 每個任務目標由哪個情境負責；cases 依人設順序輪流使用。 */
export type Play = { scenario: string; goal: string; cases: string[] };
export type Easy = { goal: string; expected: string };
/** 任務草稿：第一個用示範站預期結果的任務，其餘只看首頁。 */
const draftOf = ({ scenario, goal }: Play, easy: Easy[]) => {
  const main = expected.get(scenario)!.tasks.find((t) => t.goal === goal)!, more = { session: "fresh", login: "not_required", requiredData: [], prerequisiteTaskNumbers: [], allowedScopeDescription: "只在這個網站內操作。", missingConditionHandling: "標示為條件不足。" };
  return {
    tasks: [
      { name: "預約一本書", goal, availableData: main.availableData, ...more, successCriteria: main.successCriteria.map(({ id: _, ...c }) => c), stopBoundaries: main.stopBoundaries },
      ...easy.map((e, i) => ({ name: `看首頁 ${i + 1}`, goal: e.goal, availableData: [], ...more, successCriteria: [{ description: `畫面顯示「${e.expected}」`, check: "visible_text", expected: e.expected }], stopBoundaries: [] })),
    ],
    missingConditions: [], leakRisks: [],
  };
};
export const EASY: Easy[] = [{ goal: "看看現在有哪本書可以預約。", expected: "海邊的一天" }, { goal: "看看要到哪裡領取。", expected: "再選擇要到哪一間分館領取" }];
export async function startClaude({ plays, easy = EASY }: { plays: Play[]; easy?: Easy[] }) {
  const state = { mode: "ok" as Mode, /** 停在這個目標的第幾回合，直到改成 null。 */ hold: null as { goal: string; turn: number } | null };
  const count: Record<Kind, number> = { decision: 0, judgment: 0, analysis: 0, plan: 0, edits: 0, personas: 0, tasks: 0 }, prompts: { kind: Kind; text: string }[] = [], problems: string[] = [], reached = new Set<string>();
  const caseOf = ({ scenario, cases }: Play, persona: number): Case => expected.get(scenario)!.cases.find((c) => c.id === cases[persona % cases.length])!;

  function decide(body: any): Call {
    const turn = body.messages.filter((m: any) => m.role === "assistant").length + 1, text = JSON.stringify([body.system, body.messages[0]]);
    const persona = PERSONAS.findIndex((p) => text.includes(p.name)), play = plays.find((p) => text.includes(p.goal));
    if (turn === 1) return look;
    if (!play) { if (easy.some((e) => text.includes(e.goal))) return finish("completed"); throw new Error("不認得的任務"); }
    const seen: Element[] = body.messages.slice(1).filter((m: any) => m.role === "user").map((m: any) => JSON.parse(m.content[0].content[0].text)).findLast((r: any) => r.observation).observation.elements;
    const item = caseOf(play, persona), list = item.steps.flatMap(calls), next = list[turn - 2];
    if (next) return next(seen);
    if (item.results[0]!.stopReason === "no_progress_limit_reached") return list.at(-1)!(seen);
    return finish(CLAIMS[item.results.find((r) => r.stopReason?.startsWith("persona_"))?.stopReason ?? "persona_gave_up"]!);
  }
  /** 判定步驟看不到是哪個情境的劇本，只依最後的畫面對照預期結果。 */
  function judge(text: string) {
    const play = plays.find((p) => text.includes(p.goal)), evidence = rows(text, "evidenceId"), last = evidence.at(-1), criteria = rows(text, "criterionId"), shown = plain(last?.visibleText ?? "");
    const all = play ? expected.get(play.scenario)!.cases.concat(["F02", "F08"].includes(play.scenario) ? expected.get("F07")!.cases : []) : [];
    const item = all.find((c) => c.end.visible.length && c.end.visible.every((t) => shown.includes(plain(t))) && !(c.end.notVisible ?? []).some((t) => shown.includes(plain(t)))), result = item?.results[0];
    const met = result?.outcome === "completed", blocked = result?.blockedReason ?? null;
    return {
      criteria: (criteria.length ? criteria : [{ criterionId: "crt_none" }]).map(({ criterionId }) => ({ criterionId, verdict: met && criteria.length ? "met" : "not_met", rationale: met ? "最後的畫面列出這項內容。" : "畫面上沒有出現。", quote: null, evidenceIds: met && criteria.length ? [last.evidenceId] : [] })),
      blockedReason: blocked, blockedRationale: blocked && "畫面上的說明。", blockedEvidenceIds: blocked ? [last.evidenceId] : [],
    };
  }
  /** 把「下一步」沒反應列為阻斷；同時硬把條件不足與執行錯誤也列成問題，用來確認程式會擋下。 */
  function analyze(text: string) {
    const attempts = rows(text, "attemptId"), actions = rows(text, "actionId");
    const issue = (title: string, ids: string[], own: any[]) => ({
      severity: "blocker", title, observedFact: "點擊之後畫面沒有出現需要的內容。", impact: "本輪的模擬人設沒有完成任務。", possibleCause: null, recommendation: "讓按鈕執行下一步。", affectedAttemptIds: ids, relatedActionIds: own.map((a) => a.actionId),
      reproductionSteps: own.slice(0, 1).map((a) => ({ text: "點擊按鈕", actionId: a.actionId })), evidenceIds: own.slice(0, 1).map((a) => a.afterEvidenceId),
    });
    const stuck = actions.filter((a) => a.targetLabel === "下一步" && a.progressResult === "no_progress"), issues = stuck.length ? [issue(ISSUE, [...new Set(stuck.map((a) => a.attemptId))], stuck)] : [];
    for (const outcome of ["blocked_precondition", "execution_error"]) {
      const ids = attempts.filter((a) => a.outcome === outcome).map((a) => a.attemptId), own = actions.filter((a) => ids.includes(a.attemptId) && a.afterEvidenceId);
      if (own.length) issues.push(issue(`${WRONG}${outcome}`, ids, own));
    }
    return { issues, observations: [] };
  }
  const fix = expected.get("F07")!.referenceFix!;
  const kindOf = (body: any): Kind => {
    if (body.tools) return "decision";
    const schema = JSON.stringify(body.output_config.format.schema);
    return schema.includes("blockedRationale") ? "judgment" : schema.includes("reproductionSteps") ? "analysis" : schema.includes("notPlanned") ? "plan" : schema.includes("strategySummary") ? "personas" : schema.includes("missingConditionHandling") ? "tasks" : "edits";
  };
  const answer = (kind: Kind, text: string): unknown => ({
    judgment: () => judge(text), analysis: () => analyze(text),
    personas: () => ({ personas: PERSONAS.map(({ personaId: _, ...p }) => p), assumptions: ["假設一般訪客"] }), tasks: () => draftOf(plays[0]!, easy),
    plan: () => ({ items: [{ issueIds: idsIn(text, "issueId"), purpose: "讓「下一步」按下後有反應", files: [fix.path], approach: "改正按鈕名稱", causeStatus: "confirmed_in_source", expectedEffect: "按下後出現核對畫面", tradeoffs: "沒有明顯取捨" }], notPlanned: [] }),
    edits: () => ({ edits: [{ planItemId: idsIn(text, "planItemId")[0], path: fix.path, oldText: fix.oldText, newText: fix.newText }] }),
  } as Record<Kind, () => unknown>)[kind]();

  const server = createServer(async (request, response) => {
    let raw = "";
    request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
    for await (const chunk of request) raw += chunk;
    const fail = (status: number, type: string) => { response.writeHead(status, { "content-type": "application/json", "request-id": "req_fake" }).end(JSON.stringify({ type: "error", error: { type, message: "x" }, request_id: "req_fake" })); };
    if (state.mode === "rejected" || request.headers.authorization !== `Bearer ${KEY}`) return fail(401, "authentication_error");
    if (request.method === "GET") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ type: "model", id: "claude-opus-5-6", display_name: "fake", created_at: "2026-01-01T00:00:00Z" }));
    if (state.mode === "quota") return fail(402, "billing_error");
    try {
      const body = JSON.parse(raw), kind = kindOf(body);
      count[kind]++;
      prompts.push({ kind, text: raw });
      if (kind !== "decision") return reply(response, "end_turn", { type: "text", text: JSON.stringify(answer(kind, body.messages[0].content.find((c: any) => c.type === "text").text)) });
      const turn = body.messages.filter((m: any) => m.role === "assistant").length + 1, call = decide(body);
      if (state.hold && turn === state.hold.turn && JSON.stringify(body.messages[0]).includes(state.hold.goal)) {
        reached.add(state.hold.goal);
        while (state.hold && !response.destroyed) await wait(20);
        if (response.destroyed) return;
      }
      reply(response, "tool_use", { type: "tool_use", id: `toolu_${count.decision}`, ...call });
    } catch (error) { problems.push(String((error as Error).stack)); response.destroy(); }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, count, prompts, problems, reached, close: () => { server.closeAllConnections(); server.close(); } };
}
export type Claude = Awaited<ReturnType<typeof startClaude>>;
export const ISSUE = "選好分館後按「下一步」沒有反應", WRONG = "不該列為問題：";
function reply(response: ServerResponse, stop_reason: string, block: object): void {
  response.writeHead(200, { "content-type": "application/json", "request-id": "req_fake" }).end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [block], stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
}

// ---- 產品 ----
/** 只留 Windows 需要的變數：沒有 Orca、沒有 Claude 金鑰，PATH 只有系統與 Node.js；LOCALAPPDATA 與 TEMP 都在暫存資料夾。 */
export function cleanEnv(dir: string, more: Record<string, string> = {}): Record<string, string> {
  const keep = ["SystemRoot", "SystemDrive", "ComSpec", "windir", "USERNAME", "USERPROFILE", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"], system = process.env.SystemRoot!;
  const made = Object.fromEntries(["LOCALAPPDATA", "APPDATA", "TEMP"].map((name) => { const path = join(dir, name.toLowerCase()); mkdirSync(path, { recursive: true }); return [name, path]; }));
  return {
    ...Object.fromEntries(keep.flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : []))), ...made, TMP: made.TEMP!, PATHEXT: ".COM;.EXE;.BAT;.CMD",
    PATH: [dirname(process.execPath), join(system, "System32"), system].join(";"), PLAYWRIGHT_BROWSERS_PATH: BROWSERS, ...more,
  };
}
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  await new Promise((go) => server.close(go));
  return port;
}
/** npm：照 README 用 npm start；否則直接執行同一個啟動程式，才能只強制結束產品本身。 */
export async function startProduct(dir: string, claude: Pick<Claude, "url">, { npm = false, env: more = {} as Record<string, string> } = {}) {
  const port = await freePort(), url = `http://127.0.0.1:${port}`, env = cleanEnv(dir, { UXT_PORT: String(port), UXT_MODEL_BASE_URL: claude.url, ...more });
  if (Object.entries(env).some(([name, value]) => /orca/i.test(name) || (name === "PATH" && /orca/i.test(value)))) throw new Error("環境中仍有 Orca");
  if (existsSync(join(ROOT, ".env"))) throw new Error("產品資料夾有 .env，驗收不讀取它");
  let child: ChildProcess | null = null, log = "";
  const home = join(env.LOCALAPPDATA!, "ux-agent-tester");
  async function start(): Promise<void> {
    const command: [string, string[]] = npm ? [env.ComSpec!, ["/d", "/s", "/c", "npm start"]] : [process.execPath, ["--env-file-if-exists=.env", "src/server/main.ts"]];
    const own = child = spawn(...command, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    for (const stream of [own.stdout!, own.stderr!]) stream.setEncoding("utf8").on("data", (chunk) => { log += chunk; });
    const from = log.length;
    for (const end = Date.now() + 90_000; !log.slice(from).includes("已啟動"); await wait(100)) if (own.exitCode !== null || Date.now() > end) throw new Error(`產品沒有啟動：${log}`);
  }
  /** 只結束自己啟動的程序。tree：連子程序一起；否則只有產品本身，像當機。 */
  async function stop(tree = true): Promise<void> {
    const own = child;
    child = null;
    if (!own || own.exitCode !== null || own.signalCode !== null) return;
    const exited = once(own, "exit");
    // 子程序可能搶先結束，讓 taskkill 回報失敗；所以不看它的結束碼，改為確認產品真的結束，殘留另由 processesUsing 檢查。
    if (tree) spawnSync(join(process.env.SystemRoot!, "System32", "taskkill.exe"), ["/PID", String(own.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); else own.kill("SIGKILL");
    if (await Promise.race([exited.then(() => false), wait(20_000).then(() => true)])) throw new Error(`產品沒有結束：${own.pid}`);
  }
  async function call(method: string, path: string, body?: object): Promise<{ status: number; body: any }> {
    const response = await fetch(`${url}/api/v1${path}`, { method, headers: { origin: url, "x-uxt-request": "1", ...(body && { "content-type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, body: response.headers.get("content-type")?.startsWith("application/json") ? JSON.parse(text) : text };
  }
  async function ok(method: string, path: string, body?: object): Promise<any> {
    const got = await call(method, path, body);
    if (got.status >= 400) throw new Error(`${method} ${path} → ${got.status} ${JSON.stringify(got.body)}`);
    return got.body;
  }
  const until = async (runId: string, test: (view: any) => unknown, timeout = 900_000): Promise<any> => {
    for (const end = Date.now() + timeout; ; await wait(200)) {
      const view = await ok("GET", `/runs/${runId}`);
      if (test(view)) return view;
      if (Date.now() > end) throw new Error(`等不到：${JSON.stringify(view.progress)}`);
    }
  };
  await start();
  return { url, port, home, data: join(home, "data"), env, start, stop, call, ok, until, log: () => log };
}
export type Product = Awaited<ReturnType<typeof startProduct>>;

// ---- 準備專案（正式端點） ----
export type TaskPlan = { scenario: string; task: string; name: string; login?: string };
/** 建立專案、產生並確認人設，再用預期結果的任務取代草稿並確認。 */
export async function prepareProject(p: Product, origin: string, tasks: TaskPlan[], refs: string[] = []): Promise<{ projectId: string; request: object }> {
  const definition = ({ scenario, task }: TaskPlan) => expected.get(scenario)!.tasks.find((t) => t.id === task)!;
  let project = await p.ok("POST", "/projects", { name: "整合驗收", url: `${origin}/${definition(tasks[0]!).startPage}`, summary: "幾個社區服務網站，主要給附近居民查資料與預約。" });
  const { projectId } = project;
  if (refs.length) project = await p.ok("PATCH", `/projects/${projectId}`, { baseVersion: project.version, accessConditions: refs.map((credentialRef) => ({ kind: "login", description: "查詢前要登入", credentialRef })) });
  await p.ok("POST", `/projects/${projectId}/access-check`);
  const personas = await p.ok("POST", `/projects/${projectId}/persona-set/generate`, { baseVersion: null });
  // AC-03：沒有依序確認就不能往下，也不能開始。
  const request = (spec: number) => ({ projectId, target: { kind: "project_url" }, personaSetVersion: personas.personaSet.version, taskSpecVersion: spec, limits: null, baseRunId: null });
  const early = await p.call("POST", "/runs", request(1)), skipped = await p.call("POST", `/projects/${projectId}/task-spec/generate`, { baseVersion: null });
  if (early.body.error?.code !== "persona_set_not_confirmed" || skipped.body.error?.code !== "persona_set_not_confirmed") throw new Error(`人設未確認卻能往下：${JSON.stringify([early, skipped])}`);
  await p.ok("POST", `/projects/${projectId}/persona-set/confirm`, { version: personas.personaSet.version, contentSha256: personas.contentSha256 });
  const draft = await p.ok("POST", `/projects/${projectId}/task-spec/generate`, { baseVersion: null }), { version } = draft.taskSpecification;
  const unconfirmed = await p.call("POST", "/runs", request(version));
  if (unconfirmed.body.error?.code !== "task_spec_not_confirmed") throw new Error(`任務未確認卻能開始：${JSON.stringify(unconfirmed)}`);
  const list = tasks.map((plan, i) => {
    const d = definition(plan);
    return {
      taskId: `tsk_accept-${i}`, name: plan.name, goal: d.goal, personaScope: "all", availableData: d.availableData,
      startConditions: { startUrl: `${origin}/${d.startPage}`, session: "fresh", login: plan.login ? "logged_in" : "not_required", credentialRef: plan.login ?? null, requiredData: [], prerequisiteTaskIds: [] },
      successCriteria: d.successCriteria.map((c) => ({ ...c, id: undefined, criterionId: `crt_${i}-${c.id}` })), maxActions: 30, noProgressLimit: 4, allowedScope: { origins: [origin], description: "只在這個網站內操作。" },
      stopBoundaries: d.stopBoundaries.map((b, j) => ({ ...b, boundaryId: `bnd_${i}-${j}` })), missingConditionHandling: "標示為條件不足。",
    };
  });
  const saved = await p.ok("PUT", `/projects/${projectId}/task-spec`, { baseVersion: version, tasks: list, resolvedReviewItemIds: draft.taskSpecification.reviewItems.filter((x: any) => x.source === "model").map((x: any) => x.reviewItemId) });
  await p.ok("POST", `/projects/${projectId}/task-spec/confirm`, { version: saved.taskSpecification.version, contentSha256: saved.contentSha256 });
  return { projectId, request: request(saved.taskSpecification.version) };
}

// ---- 核對 ----
const rules: any = await import(new URL("../../contracts/scripts/rules.mjs", import.meta.url).href);
export function violations(report: any): unknown[] { const c = rules.collector(); rules.bundleRules(report, c); return c.errors; }
/** 任務結果是否為這個情境列出的可接受結果；照劇本的人設可能被標為太早放棄。 */
export function matches(e: Expectation, caseId: string, attempt: any): boolean {
  return e.cases.find((c) => c.id === caseId)!.results.some((r) => r.scheduleStatus === attempt.scheduleStatus && r.scheduleReason === attempt.scheduleReason && r.stopReason === attempt.stopReason && r.outcome === attempt.outcome
    && r.outcomeReason === attempt.outcomeReason && r.blockedReason === (attempt.judgment?.blockedReason ?? null) && JSON.stringify(r.reviewReasons) === JSON.stringify(attempt.reviewReasons.filter((x: string) => x !== "early_give_up")));
}
/** 在資料夾的每個檔案中找機密：原文、UTF-16、網址編碼與 Base64。回傳「檔案：第幾個機密」，不印出內容。 */
export function leaks(folder: string, secrets: readonly string[]): string[] {
  if (!existsSync(folder)) throw new Error(`沒有這個資料夾：${folder}`);
  const forms = secrets.map((s) => [Buffer.from(s), Buffer.from(s, "utf16le"), Buffer.from(encodeURIComponent(s)), ...[0, 1, 2].map((shift) => Buffer.from(Buffer.concat([Buffer.alloc(shift), Buffer.from(s)]).toString("base64").slice(shift ? 4 : 0, -4)))]);
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  return files.flatMap((file) => {
    const inName = secrets.flatMap((s, i) => (file.includes(s) ? [`${file}：檔名含機密 ${i}`] : []));
    let bytes: Buffer;
    try { bytes = readFileSync(file); } catch (error) { return [...inName, `${file}：讀不到（${(error as NodeJS.ErrnoException).code}）`]; }
    return [...inName, ...forms.flatMap((all, i) => (all.some((form) => bytes.includes(form)) ? [`${file}：機密 ${i}`] : []))];
  });
}
/** 命令列中含有這個暫存資料夾的程序；只列出，不停止。 */
export function processesUsing(dir: string): string[] {
  const out = execFileSync(join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.Name) $($_.CommandLine)\" }"], { encoding: "utf8", windowsHide: true, maxBuffer: 5e7 });
  return out.split(/\r?\n/).filter((line) => line.toLowerCase().includes(dir.toLowerCase()) && !line.includes("Win32_Process"));
}
export const unzip = (zip: string, folder: string) => { mkdirSync(folder, { recursive: true }); execFileSync(join(process.env.SystemRoot!, "System32", "tar.exe"), ["-xf", zip, "-C", folder]); };
export const realHome = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "ux-agent-tester");
