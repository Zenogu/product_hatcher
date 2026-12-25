// 測試專用的啟動程式：真正的後端與網頁、暫存資料夾、本機假 Claude。由 prep-app.ts 以子程序執行。
// 預設用假的「開啟網址」，可以指定結果；帶 --real-browser 時不取代，用真正的測試瀏覽器。
// 假的開頁函式取代 src/server/prep/open-page.ts，產品程式不需要為測試留開關。
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import type { AddressInfo } from "node:net";
import type { OpenedPage, OpenPage } from "../../../src/server/prep/index.ts";
import { samplePng } from "./png.ts";
import * as brain from "./run-brain.ts";

const example = (path: string) => JSON.parse(readFileSync(new URL(`../../../contracts/examples/valid/${path}`, import.meta.url), "utf8"));
export type Control = {
  /** 之後每次開啟網址的結果。 */
  access: OpenedPage["access"]["status"];
  /** 之後每次呼叫 Claude 的結果；hold 會等到改成別的值才回覆。 */
  claude: "ok" | "invalid" | "quota" | "hold";
  /** 產生哪一組任務；library 可以在示範站的圖書館真的執行。 */
  tasks: "example" | "library";
  /** 執行測試時，從設定起第幾個任務做完第一次操作後停住，直到改成別的值。 */
  holdAttempt: number | null;
  /** 是否先不回覆問題分析。 */
  holdAnalysis: boolean;
};
const control: Control = { access: "reachable", claude: "ok", tasks: "example", holdAttempt: null, holdAnalysis: false };
/** attempts：從上次設定 holdAttempt 起開始了幾個任務。 */
const seen = { opened: [] as string[], prompts: 0, attempts: 0, analyses: 0, problems: [] as string[] };

const screenshot = samplePng();
const openPage: OpenPage = async (url) => {
  seen.opened.push(url);
  const ok = control.access === "reachable";
  return {
    access: { status: control.access, checkedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"), finalUrl: control.access === "unreachable" ? null : url, message: `假的開頁結果：${control.access}。` },
    observation: ok ? example("model/observation.json") : null, screenshot: ok ? screenshot : null,
  };
};
Object.assign(globalThis, { uxtOpenPage: openPage });
if (!process.argv.includes("--real-browser")) registerHooks({
  load: (url, context, next) => (url.endsWith("/src/server/prep/open-page.ts") ? { format: "module", shortCircuit: true, source: "export const openPage = globalThis.uxtOpenPage;" } : next(url, context)),
});

const personaDraft = () => ({ personas: example("persona-set.confirmed.json").personas.map(({ personaId: _, ...p }: { personaId: string }) => p), assumptions: ["假設一般訪客"] });
const taskDraft = () => ({
  tasks: ["查開放時間", "找親子活動", "查借閱紀錄"].map((name, i) => ({
    name, goal: ["確認星期六幾點開門。", "找到一場適合小學生的活動。", "找出目前借了哪些書。"][i], availableData: [], session: "fresh", login: i === 2 ? "logged_in" : "not_required", requiredData: [], prerequisiteTaskNumbers: [],
    successCriteria: [{ description: "畫面上看得到結果", check: "semantic", expected: null }], allowedScopeDescription: "只在圖書館網站內操作。", stopBoundaries: [], missingConditionHandling: "標示為條件不足。",
  })),
  missingConditions: [{ taskNumber: 3, condition: "需要有借閱中的書", neededFromUser: "一筆借閱紀錄" }], leakRisks: [],
});

/** 同一個小伺服器：/control 給測試調整情境，其他路徑當作 Claude。 */
const claude = createServer(async (request, response) => {
  let text = "";
  request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
  for await (const chunk of request) text += chunk;
  const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json", "request-id": "req_fake", "retry-after-ms": "2" }).end(JSON.stringify(body));
  if (request.url === "/control") {
    const change = JSON.parse(text) as Partial<Control>;
    if (change.holdAttempt) seen.attempts = 0;
    Object.assign(control, change);
    return json(200, seen);
  }
  seen.prompts++;
  while (control.claude === "hold") await new Promise((resolve) => setTimeout(resolve, 20));
  if (control.claude === "quota") return json(402, { type: "error", error: { type: "billing_error", message: "x" }, request_id: "req_fake" });
  const body = JSON.parse(text), message = (content: object, stop_reason: string) => json(200, { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [content], stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
  /** 對方已經放棄這個請求時（例如按了停止）不再等。 */
  const waitWhile = async (test: () => boolean) => { while (test() && !response.destroyed) await new Promise((resolve) => setTimeout(resolve, 20)); };
  try {
    if (brain.isDecision(body)) {
      const turn = brain.turnOf(body), attempt = turn === 1 ? ++seen.attempts : seen.attempts;
      if (turn === 3) await waitWhile(() => control.holdAttempt === attempt);
      return message({ type: "tool_use", id: `toolu_${seen.prompts}`, ...brain.decide(body) }, "tool_use");
    }
    if (brain.isJudgment(body)) return message({ type: "text", text: JSON.stringify(brain.judge(body)) }, "end_turn");
    if (brain.isAnalysis(body)) {
      seen.analyses++;
      await waitWhile(() => control.holdAnalysis);
      return message({ type: "text", text: JSON.stringify(brain.analyze(body)) }, "end_turn");
    }
  } catch (error) {
    seen.problems.push(String(error)); // 由測試檢查；劇本對不上畫面時不可默默通過
    return json(400, { type: "error", error: { type: "invalid_request_error", message: "x" }, request_id: "req_fake" });
  }
  const personas = JSON.stringify(body.output_config.format.schema).includes("strategySummary");
  const content = control.claude === "invalid" ? "{" : JSON.stringify(personas ? personaDraft() : control.tasks === "library" ? brain.libraryTasks() : taskDraft());
  return message({ type: "text", text: content }, "end_turn");
}).listen(0, "127.0.0.1");
await once(claude, "listening");
const claudeUrl = `http://127.0.0.1:${(claude.address() as AddressInfo).port}`;

const { buildApp } = await import("../../../src/server/app.ts"), { loadConfig } = await import("../../../src/server/config.ts");
// 後端要先知道自己的埠才能檢查來源，所以先借一個空埠。
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const port = (probe.address() as AddressInfo).port;
await new Promise((resolve) => probe.close(resolve));
const app = await buildApp({ config: { ...loadConfig(), port, modelBaseUrl: claudeUrl } });
await app.listen({ host: "127.0.0.1", port });

// 父程序結束或關閉連線時一起結束，不留下程序。
process.once("disconnect", () => { claude.closeAllConnections(); claude.close(); Object.assign(control, { claude: "ok", holdAttempt: null, holdAnalysis: false }); void app.close().finally(() => process.exit(0)); });
process.send!({ url: `http://127.0.0.1:${port}`, control: `${claudeUrl}/control` });
