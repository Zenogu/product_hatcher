// 用真的 Chromium 與示範站跑整輪測試；模型是本機假伺服器。只挑代表情境，完整的 6 人 × 3 任務規則在 runs.test.ts。
import { cpSync, readFileSync, realpathSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, expect, onTestFinished, test, vi } from "vitest";
import { startDemoSite, type DemoSiteOptions } from "../../../demo-site/server.ts";
import type { createTaskBrowser } from "../../../src/server/browser/index.ts";
import { scan } from "../../../src/server/revision/scan.ts";
import { ownBrowsers, previewPortsTurn, serve } from "../browser/support.ts";
import { revisedCopy, scenarioDir } from "../demo-site/walk.ts";
import { example } from "../server/helpers.ts";
import { click, done, look, start as startWorld, statuses, tally, type Reply, type StartOptions, type TaskChange, type Turn } from "./helpers.ts";

const { createTaskBrowser: real } = await import("../../../src/server/browser/index.ts");
const start = (options: StartOptions) => startWorld(vi.fn<typeof createTaskBrowser>(), { open: real, ...options });
const LONG = 240_000; // 電腦忙碌時才會用到，條件成立就立刻繼續
async function demo(options?: DemoSiteOptions) { const site = await startDemoSite(options); onTestFinished(() => site.close()); return site; }
afterAll(async () => { expect(await ownBrowsers(), "殘留的 Chromium 程序").toEqual([]); }, 120_000);

const shows = (expected: string, i: number): Pick<TaskChange, "successCriteria"> => ({ successCriteria: [{ criterionId: `crt_${i}`, description: `看到「${expected}」`, check: "visible_text", expected }] as never });
/** 第一個任務要操作；後兩個沿用同一個瀏覽器，只看首頁。 */
const tasksFor = (startUrl: string, goal: string, expected: string, home: string): TaskChange[] => [
  { goal, ...shows(expected, 0), startConditions: { startUrl } },
  ...[1, 2].map((i): TaskChange => ({ goal: `看看首頁有什麼（${i}）`, ...shows(home, i), startConditions: { startUrl, session: "continue" } })),
];
const COURSE = "找出星期三晚上的課程", findCourse = (t: Turn): Reply => (t.turn === 1 ? look : t.goal.includes(COURSE) && t.turn === 2 ? click(t, "課程表") : done);
const sports = (origin: string) => ({ origin, tasks: tasksFor(`${origin}/sports/index.html`, COURSE, "星期三 19:00　瑜伽伸展", "動一動，心情也會好"), decide: findCourse });

test("整輪跑完：六位人設各用一個新的瀏覽器，截圖與紀錄齊全", { timeout: 300_000 }, async () => {
  const site = await demo(), t = await start(sports(site.origin)), runId = await t.create(), stream = await t.listen(runId, { after: 0 }), view = await t.ended(runId, LONG);
  expect(view.run).toMatchObject({ status: "completed", error: null });
  expect((view.attempts as { outcome: string | null }[]).map((a) => a.outcome)).toEqual(Array(18).fill("completed"));
  await t.until(runId, (v) => v.run.analysisStatus === "completed", LONG);
  expect(await t.violations(runId)).toEqual([]);
  expect(site.requests.filter((r) => r.path === "/sports/courses.html" || r.path === "sports/courses.html")).toHaveLength(6);
  const { evidence } = (await t.call("GET", `/runs/${runId}/report`)).body;
  expect(evidence.length).toBeGreaterThanOrEqual(24);
  await stream.until(t.saved(runId).length);
  expect(stream.events).toEqual(t.saved(runId));
});

test("操作送出後才停止：等操作結束並保存，不再操作網站", { timeout: 300_000 }, async () => {
  const site = await demo({ faults: ["page-slow"] }), t = await start(sports(site.origin)), runId = await t.create();
  const opened = () => site.requests.filter((r) => r.path.endsWith("sports/courses.html")).length;
  await vi.waitFor(() => expect(opened()).toBe(1), { timeout: LONG, interval: 20 }); // 點擊已經送到網站，網站還沒回應
  const stop = await t.call("POST", `/runs/${runId}/stop`);
  expect([stop.status, stop.body.run.status]).toEqual([202, "stopping"]);
  const view = await t.ended(runId, LONG), report = (await t.call("GET", `/runs/${runId}/report`)).body;
  expect(view.run).toMatchObject({ status: "stopped", stopReason: "user_stopped" });
  expect(tally(view)).toEqual({ interrupted: 1, not_run: 17 });
  expect((view.attempts as object[])[0]).toMatchObject({ outcome: null, judgmentStatus: "not_judged", scheduleReason: "user_stopped" });
  const clicks = report.actions.filter((a: any) => a.kind === "click");
  expect(clicks).toHaveLength(1); // 已送出的點擊有留下紀錄，不會當成沒發生
  expect(clicks[0].status).not.toBe("cancelled");
  expect(clicks[0].startedAt <= view.run.stopRequestedAt!).toBe(true);
  expect(await t.violations(runId)).toEqual([]);
  const asked = t.claude.requests.length, visits = site.requests.length;
  await new Promise((go) => setTimeout(go, 500));
  expect([t.claude.requests.length, site.requests.length]).toEqual([asked, visits]);
});

/** 4312 是契約固定的埠；被別的程式占用時據實失敗，不去停止對方。 */
const portFree = (port: number) => new Promise<boolean>((go) => { const probe = createServer().once("error", () => go(false)).listen({ host: "127.0.0.1", port, exclusive: true }, () => probe.close(() => go(true))); });

test("測試修改版：瀏覽器真的開啟 4312 的副本，原網站沒有收到請求", { timeout: 900_000 }, async () => {
  await previewPortsTurn();
  for (const port of [4311, 4312]) expect(await portFree(port), `${port} 埠被其他程式占用，無法驗證修改版測試`).toBe(true);
  const GOAL = "安排好在東區分館領書", site = await demo(), startUrl = `${site.origin}/pickup/index.html`;
  const steps = (t: Turn): Reply => {
    if (t.turn === 1) return look;
    if (!t.goal.includes(GOAL)) return done;
    const branch = () => t.elements.find((e) => e.role === "select")!.elementId;
    return [
      () => click(t, "預約這本書"),
      (): Reply => ({ name: "click", input: { elementId: branch(), x: null, y: null, clickCount: 1, reason: "點開選單" } }),
      (): Reply => ({ name: "select_option", input: { elementId: branch(), optionLabel: "東區分館", reason: "住在東區" } }),
      () => click(t, "下一步"),
    ][t.turn - 2]?.() ?? done;
  };
  let hold = false;
  const t = await start({ origin: site.origin, home: "/pickup/", tasks: tasksFor(startUrl, GOAL, "請核對預約內容", "海邊的一天"), decide: (x) => (hold || x.persona !== "per_01" ? () => {} : steps(x)) });

  // 原本那一輪：只需要它凍結的設定，所以馬上停止。
  hold = true;
  const base = await t.create();
  await t.call("POST", `/runs/${base}/stop`);
  await t.ended(base, LONG);
  hold = false;

  // 修改版：原始檔是示範站，副本只修好「下一步」。
  const fixed = revisedCopy(), revisionId = "rev_demo", copy = join(t.data, "revisions", revisionId, "copy"), original = realpathSync.native(scenarioDir("F02"));
  onTestFinished(fixed.remove);
  cpSync(fixed.dir, copy, { recursive: true });
  const [before, after] = await Promise.all([scan({ dir: original, only: null }), scan({ dir: realpathSync.native(copy), only: null })]);
  if (before.status !== "ok" || after.status !== "ok") throw new Error("示範站讀不到");
  const source = example("change/source.json"), revision = example("change/revision.json");
  t.put(`sources/${source.sourceId}.json`, { ...source, runId: base, manifest: before.manifest, manifestSha256: before.sha256 });
  t.put(`sources/${source.sourceId}.local.json`, { dir: original, only: null });
  t.put(`revisions/${revisionId}/revision.json`, {
    ...revision, runId: base, copyManifestSha256: after.sha256, originalManifestSha256Before: before.sha256, originalManifestSha256After: before.sha256, baseManifestSha256Before: before.sha256, baseManifestSha256After: before.sha256,
  });

  const visits = site.requests.length, runId = await t.create({ target: { kind: "revision", revisionId }, baseRunId: base });
  const view = await t.until(runId, (v) => v.progress.counts.finished >= 3 || !["pending", "running"].includes(v.run.status), LONG);
  expect(view.run.snapshot.target).toMatchObject({ kind: "revision", revisionId, previewOrigin: "http://127.0.0.1:4312", copyManifestSha256: after.sha256 });
  expect(view.run.comparison).toEqual({ baseRunId: base, changedSettings: ["test_target"] });
  expect((view.attempts as { outcome: string | null }[]).slice(0, 3).map((a) => a.outcome)).toEqual(["completed", "completed", "completed"]);
  await t.call("POST", `/runs/${runId}/stop`); // 其餘人設走的是同一條路，不重複跑
  const ended = await t.ended(runId, LONG);
  expect([ended.run.status, statuses(ended).slice(0, 3)]).toEqual(["stopped", ["finished", "finished", "finished"]]);
  expect(await t.violations(runId)).toEqual([]);

  const { evidence } = (await t.call("GET", `/runs/${runId}/report`)).body, urls: string[] = evidence.map((e: any) => e.url);
  expect(urls).toContain("http://127.0.0.1:4312/reserve.html");
  expect(urls.every((url) => url.startsWith("http://127.0.0.1:4312/"))).toBe(true);
  expect(site.requests).toHaveLength(visits);
  expect(readFileSync(join(original, "reserve.js"), "utf8")).toContain("next-button");
  await t.close();
  for (const port of [4311, 4312]) expect(await portFree(port)).toBe(true);
});

test("測修改版時記錄實際遇到的限制；換任務重新計算，字型與圖片不算", { timeout: 900_000 }, async () => {
  await previewPortsTurn();
  expect(await portFree(4312), "4312 埠被其他程式占用，無法驗證預覽限制").toBe(true);
  const other = await serve((_, response) => { response.writeHead(200, { "access-control-allow-origin": "*" }).end("{}"); }), official = `http://127.0.0.1:${other.port}`, outside = `http://localhost:${other.port}`;
  onTestFinished(() => other.close());
  const page = `<!doctype html><meta charset="utf-8"><title>預覽</title><img src="/none.png" alt=""><style>@font-face { font-family: x; src: url(/none.woff2) } p { font-family: x }</style><p>內容</p>
    <button onclick="fetch('${outside}/api')">外部資料</button><button onclick="fetch('/api/books')">本機資料</button><a href="${official}/books">正式網站</a><button onclick="fetch('/ok.json')">正常資料</button>`;
  const preview = createHttpServer((request, response) => {
    if (request.url === "/index.html") return void response.writeHead(200, { "content-type": "text/html" }).end(page);
    if (request.url === "/ok.json") return void response.writeHead(200, { "content-type": "application/json" }).end("{}");
    response.writeHead(404).end();
  });
  await new Promise<void>((go) => preview.listen({ host: "127.0.0.1", port: 4312, exclusive: true }, go));
  onTestFinished(() => new Promise<void>((go) => { preview.close(() => go()); preview.closeAllConnections(); }));
  const browser = await real({ previewPort: 4312, limits: { actionTimeoutMs: 30_000, navigationTimeoutMs: 60_000, settleTimeoutMs: 5000, noiseSampleIntervalMs: 200 } });
  onTestFinished(() => browser.close());
  const met: Record<string, string[]> = {};
  for (const label of ["外部資料", "本機資料", "正式網站", "正常資料"]) {
    const task = await browser.start({
      runId: "run_a", personaId: "per_01", taskId: "tsk_01", attemptId: "att_a", startUrl: "http://127.0.0.1:4312/index.html", origins: ["http://127.0.0.1:4312"], siteUrl: `${official}/`,
      stopBoundaries: [], credential: null, redact: String, recorder: { evidence: async () => {}, action: async () => {} },
    });
    expect(task.previewLimits()).toEqual([]);
    const target = task.started.observation!.elements.find((e) => e.visibleLabel === label)!;
    await task.act({ name: "click", input: { elementId: target.elementId, x: null, y: null, clickCount: 1, reason: "試試看" } }, { modelTurn: 1 });
    met[label] = task.previewLimits();
  }
  expect(met).toEqual({ 外部資料: ["external_request"], 本機資料: ["local_request_missing"], 正式網站: ["site_link"], 正常資料: [] });
});
