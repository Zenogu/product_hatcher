// 靜態修改測試共用：真正的後端、暫存資料夾、本機假 Claude，以及會真的向預覽伺服器讀檔的假瀏覽器。
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import { buildApp } from "../../../src/server/app.ts";
import { loadConfig } from "../../../src/server/config.ts";
import type { OpenPreviewPage, PreviewPage } from "../../../src/server/revision/index.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { example, fakeClaude, message, ROOT, tempDir } from "../server/helpers.ts";

export const full = example("run_full/run.json"), revised = example("run_revised/run.json");
export const RUN = full.run.runId as string, PROJECT = full.run.projectId as string, REVISED = revised.run.runId as string;
export const ISSUES = full.analysis.issues.map((i: any) => i.issueId) as string[];
const rules: any = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);

export const SITE: Record<string, string> = {
  "index.html": '<!doctype html><html lang="zh-Hant"><head><title>圖書館</title><link rel="stylesheet" href="style.css"></head><body><h1>圖書館</h1><a href="events/1.html">活動</a><img src="img/logo.png" alt=""></body></html>\n',
  "events/1.html": '<!doctype html><html><head><title>活動</title><link rel="stylesheet" href="../style.css"></head><body><button id="book">預約</button><script src="../app.js"></script></body></html>\n',
  "hours.html": "<!doctype html><html><head><title>時間</title></head><body><p>九點開門</p></body></html>\n",
  "app.js": "document.querySelector('#book').addEventListener('clik', goConfirm);\nfunction goConfirm() { location.href = '1/confirm.html'; }\n",
  "style.css": "body { margin: 0 }\r\nbutton { color: #999 }\r\n",
  "img/logo.png": "not really a picture",
};
export function writeSite(dir: string, site: Record<string, string | Uint8Array> = SITE): string {
  for (const [path, data] of Object.entries(site)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), data); }
  return dir;
}
/** 資料夾內每個檔案的內容，用來確認一個位元組都沒有改變。 */
export const contents = (dir: string): Record<string, string> =>
  Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => {
    const path = join(f.parentPath, f.name);
    return [path.slice(dir.length + 1).replaceAll("\\", "/"), readFileSync(path).toString("base64")];
  }).sort());

export const answer = (value: unknown) => message("end_turn", [{ type: "text", text: JSON.stringify(value) }]);
export const planItem = (over: object = {}) => ({ issueIds: ISSUES, purpose: "讓預約按鈕有反應", files: ["app.js"], approach: "改正事件名稱", causeStatus: "confirmed_in_source", expectedEffect: "按下後前往確認頁", tradeoffs: "無", ...over });
export const planAnswer = (items: object[] = [planItem()], notPlanned: object[] = []) => answer({ items, notPlanned });
export type Edit = { path: string; oldText: string; newText: string; item?: number; planItemId?: string };
export const FIX: Edit = { path: "app.js", oldText: "'clik'", newText: "'click'" };
/** 依請求裡的項目順序填入 planItemId。 */
export const editsAnswer = (...edits: Edit[]): Parameters<typeof fakeClaude>[0][number] => (response, seen) => {
  const ids = [...new Set([...(seen.body.messages[0].content[0].text as string).matchAll(/"planItemId":"(pit_[\w-]+)"/g)].map((m) => m[1]))];
  answer({ edits: edits.map(({ item = 0, planItemId = ids[item], path, oldText, newText }) => ({ planItemId, path, oldText, newText })) })(response, seen);
};

// ---- 假瀏覽器 ----
export function fakePng(seed: string, width = 1280, height = 800): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(head);
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, createHash("sha256").update(seed).digest()]);
}
/** 畫面由頁面與它載入的樣式決定；程式裡有 boom() 就回報錯誤。 */
export const readPage: OpenPreviewPage = async (url, { signal }): Promise<PreviewPage> => {
  const get = async (from: string) => { const response = await fetch(from, { signal }); return { ok: response.ok, text: await response.text() }; };
  const page = await get(url);
  const linked = await Promise.all([...page.text.matchAll(/(?:src|href)="([^"]+\.(?:css|js))"/g)].map(async (m) => ({ path: m[1]!, ...await get(new URL(m[1]!, url).href) })));
  const seen = page.text + linked.filter((x) => x.path.endsWith(".css")).map((x) => x.text).join("");
  return {
    maxScrollY: 0, screenshot: async (y) => fakePng(`${y}${seen}`), close: async () => {}, requests: () => [{ url, resourceType: "document", outcome: "ok" }],
    errors: () => linked.flatMap((x) => (x.text.includes("boom()") ? [`boom is not defined at ${new URL(x.path, url).href}`] : [])),
  };
};

type Method = "GET" | "PUT" | "POST";
type Handlers = Parameters<typeof fakeClaude>[0];
export type Started = Awaited<ReturnType<typeof start>>;

/** open 是各測試檔以 vi.mock 換掉的瀏覽器函式。 */
export async function start(open: ReturnType<typeof vi.fn<OpenPreviewPage>>, handlers: Handlers = [planAnswer(), editsAnswer(FIX)]) {
  open.mockReset().mockImplementation(readPage);
  const dir = tempDir(), claude = await fakeClaude(handlers), log: string[] = [];
  const data = join(dir, "data"), site = writeSite(join(dir, "library-site"));
  const put = (path: string, value: unknown) => { mkdirSync(dirname(join(data, path)), { recursive: true }); writeFileSync(join(data, path), JSON.stringify(value)); };
  put(`projects/${PROJECT}/project.json`, full.run.snapshot.project);
  put(`runs/${RUN}/run.json`, full.run);
  put(`runs/${RUN}/analysis.json`, full.analysis);
  const config = { ...loadConfig({ UXT_DATA_DIR: data, UXT_SECRETS_DIR: join(dir, "secrets") }), modelBaseUrl: claude.url };
  const build = () => buildApp({ config, logStream: { write: (line) => { log.push(line); } } });
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key-not-real");
  let app = await build();
  onTestFinished(async () => { await app.close(); vi.unstubAllEnvs(); });
  const host = `127.0.0.1:${config.port}`, headers = { host, origin: `http://${host}`, "x-uxt-request": "1" };
  const call = async (method: Method, url: string, payload?: object) => {
    const response = await app.inject({ method, url: `/api/v1${url}`, headers, ...(payload && { payload }) });
    const body = response.headers["content-type"]?.toString().startsWith("application/json") ? response.json() : response.rawPayload;
    if (response.statusCode >= 400) expect(validator("error.schema.json")(body)).toBe(true);
    return { status: response.statusCode, body, code: body?.error?.code as string | undefined, headers: response.headers };
  };
  const register = (path = site, entryHtml: string | null = null, runId = RUN) =>
    call("POST", `/runs/${runId}/sources`, { path, entryHtml, correspondence: { relation: "same_version", note: "與受測網站相同" } });
  const plan = (base: object, adjustment: string | null = null, runId = RUN) => call("POST", `/runs/${runId}/change-plans`, { base, adjustment });
  const confirm = async (planId: string) => {
    const { body } = await call("GET", `/change-plans/${planId}`);
    return call("POST", `/change-plans/${planId}/confirm`, { version: body.changePlan.version, contentSha256: body.contentSha256 });
  };
  const finish = async (revisionId: string) => {
    await vi.waitFor(async () => { expect((await call("GET", `/revisions/${revisionId}`)).body.status).toMatch(/^(ready|failed)$/); }, { timeout: 10_000, interval: 15 });
    return (await call("GET", `/revisions/${revisionId}`)).body;
  };
  /** 登錄 → 計畫 → 確認，停在開始修改之前。 */
  const confirmed = async () => {
    const source = await register();
    expect(source.status).toBe(201);
    const made = await plan({ kind: "source", sourceId: source.body.sourceId });
    expect(made.status).toBe(201);
    const { planId } = made.body.changePlan;
    expect((await confirm(planId)).status).toBe(200);
    return { source: source.body, planId: planId as string };
  };
  const revise = async (planId: string) => {
    const made = await call("POST", `/change-plans/${planId}/revisions`);
    expect(made.status).toBe(202);
    return finish(made.body.revisionId);
  };
  /** 用契約自己的規則（R19、R20、R24）檢查，回傳違反的項目。 */
  const violations = async (revision: any, base: { revision: any; manifest: any[] } | null = null) => {
    const found: string[] = [], source = (await call("GET", `/sources/${revision.sourceId}`)).body, { changePlan } = (await call("GET", `/change-plans/${revision.planId}`)).body;
    const check = (ok: unknown, rule: string, text: string) => { if (!ok) found.push(`${rule} ${text}`); };
    rules.changeRules({ source, plan: changePlan, revision, analysis: full.analysis, run: full.run, base }, { check }, (path: string) => readFileSync(join(data, "revisions", revision.revisionId, path)));
    return found;
  };
  return {
    dir, data, site, claude, call, register, plan, confirm, confirmed, finish, revise, violations, put, log: () => log.join(""),
    copy: (revisionId: string) => join(data, "revisions", revisionId, "copy"),
    close: () => app.close(), restart: async () => { await app.close(); app = await build(); },
  };
}
