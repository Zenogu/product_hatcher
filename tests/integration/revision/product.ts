// 修改功能整體驗收共用：以真正的啟動程式 main.ts 執行產品（可以強制關閉再重開）、本機假 Claude、暫存資料夾。沒有使用真實 Claude。
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { files, openStorage } from "../../../src/server/storage/index.ts";
import { seed } from "../export/support.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const wait = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });

export function writeTree(dir: string, tree: Record<string, string>): string {
  for (const [path, text] of Object.entries(tree)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); }
  return dir;
}
/** 檔案清單與每個檔案的內容雜湊；多一個、少一個或改一個位元組都會不同。 */
export const hashes = (dir: string): Record<string, string> =>
  Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => {
    const path = join(f.parentPath, f.name);
    return [path.slice(dir.length + 1).replaceAll("\\", "/"), createHash("sha256").update(readFileSync(path)).digest("hex")];
  }).sort());

// ---- 假 Claude ----
type Kind = "decision" | "judgment" | "analysis" | "plan" | "edits";
export type DraftItem = { purpose: string; files: string[]; approach: string };
export type DraftEdit = { path: string; oldText: string; newText: string };
export type Script = {
  /** 依序使用，用完後重複最後一個。所有問題都掛在每一項。 */
  plans: DraftItem[][];
  /** 每筆修改對應同順序的項目；"hold" 一直不回覆。 */
  edits: (DraftEdit[] | "hold")[];
};
const kindOf = (body: any): Kind => {
  if (body.tools) return "decision";
  const schema = JSON.stringify(body.output_config.format.schema);
  return schema.includes("blockedRationale") ? "judgment" : schema.includes("reproductionSteps") ? "analysis" : schema.includes("notPlanned") ? "plan" : "edits";
};
/** 提示把每份資料放在單獨一行 JSON。 */
const rows = (text: string, firstKey: string): any[] => JSON.parse(text.split("\n").find((line) => line.startsWith(`[{"${firstKey}"`)) ?? "[]");
const idsIn = (text: string, name: string) => [...new Set([...text.matchAll(new RegExp(`"${name}":"([\\w-]+)"`, "g"))].map((m) => m[1]!))];

/** 預約活動要真的點進去按「預約」；其他任務看過首頁就結束。 */
function decide(body: any): { name: string; input: object } {
  const turn = body.messages.filter((m: any) => m.role === "assistant").length + 1, reason = "依畫面操作";
  if (turn === 1) return { name: "wait_and_observe", input: { reason } };
  const label = JSON.stringify([body.system, body.messages[0]]).includes("預約一場親子活動") ? ["活動", "預約"][turn - 2] : undefined;
  if (!label) return { name: "finish_task", input: { claim: "completed", explanation: "畫面上看到了" } };
  const seen = body.messages.slice(1).filter((m: any) => m.role === "user").map((m: any) => JSON.parse(m.content[0].content[0].text)).findLast((r: any) => r.observation).observation.elements;
  return { name: "click", input: { elementId: seen.find((e: any) => e.visibleLabel?.trim() === label).elementId, x: null, y: null, clickCount: 1, reason } };
}
function judge(text: string) {
  const shown = rows(text, "evidenceId").at(-1), quote = (shown.visibleText as string).split("\n").findLast((line) => line.trim())!;
  return { criteria: rows(text, "criterionId").map(({ criterionId }) => ({ criterionId, verdict: "met", rationale: "最後的畫面有這段文字。", quote, evidenceIds: [shown.evidenceId] })), blockedReason: null, blockedRationale: null, blockedEvidenceIds: [] };
}

async function startClaude(script: Script) {
  const count: Record<Kind, number> = { decision: 0, judgment: 0, analysis: 0, plan: 0, edits: 0 }, problems: string[] = [], prompts: { kind: Kind; text: string }[] = [];
  const take = <T>(list: readonly T[], n: number): T => list[Math.min(n, list.length) - 1]!;
  const server = createServer(async (request, response) => {
    let raw = "";
    request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
    for await (const chunk of request) raw += chunk;
    const send = (stop_reason: string, block: object) => reply(response, stop_reason, block), text = (value: unknown) => send("end_turn", { type: "text", text: JSON.stringify(value) });
    try {
      const body = JSON.parse(raw), kind = kindOf(body), input: string = kind === "decision" ? "" : body.messages[0].content[0].text, n = ++count[kind];
      prompts.push({ kind, text: raw });
      if (kind === "decision") return send("tool_use", { type: "tool_use", id: `toolu_${n}`, ...decide(body) });
      if (kind === "judgment") return text(judge(input));
      if (kind === "analysis") return text({ issues: [], observations: [] });
      if (kind === "plan") return text({ items: take(script.plans, n).map((item) => ({ issueIds: idsIn(input, "issueId"), causeStatus: "confirmed_in_source", expectedEffect: "使用者看得到結果", tradeoffs: "沒有明顯取捨", ...item })), notPlanned: [] });
      const edits = take(script.edits, n), ids = idsIn(input, "planItemId");
      if (edits !== "hold") text({ edits: edits.map((edit, i) => ({ planItemId: ids[i], ...edit })) });
    } catch (error) { problems.push(String((error as Error).stack)); response.destroy(); }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, count, problems, prompts, close: () => { server.closeAllConnections(); server.close(); } };
}
function reply(response: ServerResponse, stop_reason: string, block: object): void {
  response.writeHead(200, { "content-type": "application/json", "request-id": "req_fake" })
    .end(JSON.stringify({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content: [block], stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
}

// ---- 產品 ----
const free = (port: number) => new Promise<number | null>((go) => {
  const probe = createServer().once("error", () => go(null)).listen({ host: "127.0.0.1", port, exclusive: true }, () => { const { port: got } = probe.address() as AddressInfo; probe.close(() => go(got)); });
});
/** 4311、4312 是契約固定的埠；呼叫者要先用 browserTurn("preview-ports") 排隊。這裡只等上一個程序放開，被別的程式占用就據實失敗，不去停止對方。 */
async function previewPortsFree(): Promise<void> {
  for (const end = Date.now() + 30_000; ;) {
    if (await free(4311) && await free(4312)) return;
    if (Date.now() > end) throw new Error("4311 或 4312 埠一直被其他程式占用，無法驗收預覽");
    await wait(500);
  }
}

/** data：一輪已結束的測試（契約範例格式）。dir 由呼叫者建立與刪除。 */
export async function startProduct(dir: string, data: any, script: Script) {
  const dataDir = join(dir, "data"), claude = await startClaude(script), port = (await free(0))!;
  await seed(dataDir, data);
  const storage = await openStorage(dataDir);
  await storage.write(files.project(data.run.projectId), data.run.snapshot.project);
  await storage.close();
  const url = `http://127.0.0.1:${port}`;
  let child: ChildProcess | null = null, log = "";

  async function start(): Promise<void> {
    await previewPortsFree();
    const own = child = spawn(process.execPath, ["src/server/main.ts"], {
      cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      env: { ...process.env, UXT_PORT: String(port), UXT_DATA_DIR: dataDir, UXT_SECRETS_DIR: join(dir, "secrets"), UXT_MODEL_BASE_URL: claude.url, ANTHROPIC_API_KEY: "sk-ant-FAKE-ACCEPTANCE" },
    });
    for (const stream of [own.stdout!, own.stderr!]) stream.setEncoding("utf8").on("data", (chunk) => { log += chunk; });
    for (const end = Date.now() + 60_000; !(await fetch(`${url}/api/v1/settings`).then((r) => r.ok, () => false)); await wait(100))
      if (own.exitCode !== null || Date.now() > end) throw new Error(`產品沒有啟動：${log}`);
  }
  /** 直接結束程序，不給它收尾的機會，像當機或從工作管理員關閉。 */
  async function kill(): Promise<void> {
    const own = child;
    child = null;
    if (!own || own.exitCode !== null || own.signalCode !== null) return;
    const exited = once(own, "exit");
    own.kill("SIGKILL");
    await exited;
  }
  async function get(path: string): Promise<any> {
    const response = await fetch(`${url}/api/v1${path}`), body = await response.json();
    if (!response.ok) throw new Error(`${path} → ${response.status} ${JSON.stringify(body)}`);
    return body;
  }
  try { await start(); } catch (error) { await kill(); claude.close(); throw error; }
  return {
    url, claude, start, kill, get, log: () => log,
    copy: (revisionId: string) => join(dataDir, "revisions", revisionId, "copy"),
    revisionIds: () => { try { return readdirSync(join(dataDir, "revisions")); } catch { return []; } },
    runIds: () => readdirSync(join(dataDir, "runs")),
    async close() { await kill(); claude.close(); },
  };
}
export type Product = Awaited<ReturnType<typeof startProduct>>;
