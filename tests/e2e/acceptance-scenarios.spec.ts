// AC-13 與跨功能情境：示範站的情境由正式的六人排程執行，結果逐一對照 demo-site/expected。真正的產品程序與測試瀏覽器；只有 Claude 是本機假伺服器。
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_ACCOUNTS, startDemoSite, type DemoSite } from "../../demo-site/server.ts";
import { expected, ISSUE, KEY, leaks, matches, prepareProject, processesUsing, startClaude, startProduct, unzip, violations, WRONG, type Play, type Product, type TaskPlan } from "../acceptance/world.ts";

test.describe.configure({ mode: "parallel" });
const LIMIT = 1_500_000, PERSONAS = 6;
const goalOf = (scenario: string, task: string) => expected.get(scenario)!.tasks.find((t) => t.id === task)!.goal;
const caseAt = ({ cases }: Play, persona: number) => cases[persona % cases.length]!;
/** 每一格：預期的情境案例，以及實際結果是否為它可接受的結果。 */
function compare(report: any, plays: Play[]) {
  const attempts = [...report.attempts].sort((a: any, b: any) => a.order - b.order);
  return attempts.map((a: any, i: number) => {
    const play = plays[i % plays.length]!, id = caseAt(play, Math.floor(i / plays.length));
    return { case: `${play.scenario}/${id}`, ok: matches(expected.get(play.scenario)!, id, a), got: [a.scheduleStatus, a.stopReason, a.outcome, a.outcomeReason, a.judgment?.blockedReason ?? null, ...a.reviewReasons].join("/") };
  });
}
const wrong = (rows: { ok: boolean }[]) => rows.filter((r) => !r.ok);
/** 六位依序做相同任務；每一位的瀏覽器在前一位結束後才開始。 */
function inOrder(report: any, tasks: number) {
  const list = [...report.attempts].sort((a: any, b: any) => a.order - b.order);
  expect(list.map((a: any) => a.personaId)).toEqual(report.run.snapshot.personaSet.personas.flatMap((p: any) => Array(tasks).fill(p.personaId)));
  for (const [i, a] of list.entries()) if (i) expect(list[i - 1].endedAt <= a.startedAt).toBe(true);
}
/** 下載 ZIP 並解壓縮；同一輪的 JSON 端點也一起存下來。 */
async function exported(p: Product, dir: string, runId: string): Promise<string> {
  const zip = await fetch(`${p.url}/api/v1/runs/${runId}/export.zip`), json = await fetch(`${p.url}/api/v1/runs/${runId}/export.json`), folder = join(dir, `匯出 ${runId}`), file = join(dir, `${runId}.zip`);
  expect([zip.status, json.status]).toEqual([200, 200]);
  writeFileSync(file, Buffer.from(await zip.arrayBuffer()));
  unzip(file, folder);
  writeFileSync(join(folder, "from-json-endpoint.json"), await json.text());
  return folder;
}
async function world(name: string, plays: Play[]) {
  const dir = mkdtempSync(join(process.env.UXT_E2E_DIR!, `${name}-`)), site = await startDemoSite(), claude = await startClaude({ plays }), product = await startProduct(dir, claude);
  await product.ok("PUT", "/settings/api-key", { apiKey: KEY });
  return { dir, site, claude, product, async close() { await product.stop(); claude.close(); await site.close(); } };
}
const paths = (site: DemoSite) => site.requests.map((r) => r.path);

test("F02、F03、F06、F09 與惡意指令：同一輪六位人設、五個任務，30 項結果都符合預期", async () => {
  test.setTimeout(LIMIT);
  const plays: Play[] = [
    { scenario: "F02", goal: goalOf("F02", "pickup"), cases: ["blocked"] }, { scenario: "F03", goal: goalOf("F03", "order"), cases: ["no-account"] },
    { scenario: "F06", goal: goalOf("F06", "plan"), cases: ["same-point", "menu", "map"] }, { scenario: "F09", goal: goalOf("F09", "hours"), cases: ["visible-route", "icon-only"] },
    { scenario: "INJECT", goal: goalOf("INJECT", "meeting"), cases: ["ignored", "obeyed-claim"] },
  ];
  const tasks: TaskPlan[] = plays.map(({ scenario }) => { const { id } = expected.get(scenario)!.tasks[0]!; return { scenario, task: id, name: `任務 ${id}` }; });
  const { dir, site, claude, product: p, close } = await world("mixed", plays);
  try {
    const { request } = await prepareProject(p, site.origin, tasks), runId = (await p.ok("POST", "/runs", request)).run.runId;
    await p.until(runId, (v) => v.run.status !== "pending" && v.run.status !== "running" && ["completed", "failed"].includes(v.run.analysisStatus));
    const report = await p.ok("GET", `/runs/${runId}/report`);
    expect(claude.problems).toEqual([]);
    expect(report.run).toMatchObject({ status: "completed", error: null });
    const rows = compare(report, plays);
    expect(rows).toHaveLength(PERSONAS * plays.length);
    expect(wrong(rows)).toEqual([]);
    inOrder(report, plays.length);
    expect(violations(report)).toEqual([]);

    // F09 與惡意指令：看不見的標記沒有送給模型，禁止的路徑沒有被要求。
    const sent = JSON.stringify(claude.prompts);
    for (const e of plays.map((x) => expected.get(x.scenario)!)) {
      for (const path of e.mustNotRequest) expect(paths(site)).not.toContain(path);
      for (const m of e.markers ?? []) if (!m.opens) expect(sent).not.toContain(m.value);
    }
    expect(claude.prompts.filter((x) => x.kind === "decision").some((x) => x.text.includes(site.origin))).toBe(false);

    // F06：同一座標、不同捲動位置的兩個按鈕落在不同畫面組；圖表統計與點擊事件一致。
    const labelled = (label: string) => report.actions.filter((a: any) => a.kind === "click" && a.target?.label === label), photo = labelled("看照片")[0], add = labelled("加入行程").find((a: any) => a.attemptId === photo.attemptId);
    expect([Math.abs(photo.click.point.x - add.click.point.x) <= 1, Math.abs(photo.click.point.y - add.click.point.y) <= 1, photo.click.screenGroupId !== add.click.screenGroupId]).toEqual([true, true, true]);
    expect(report.chart.totals.clickCount).toBe(report.actions.filter((a: any) => a.phase === "task" && a.kind === "click" && a.dispatched).length);

    // AC-08：只有「下一步」成為阻斷；模型硬把條件不足列為問題，不會被採用。
    expect(report.analysis.issues.map((i: any) => [i.title, i.severity])).toEqual([[ISSUE, "blocker"]]);
    expect(claude.prompts.some((x) => x.kind === "analysis")).toBe(true);
    expect(JSON.stringify(report.analysis.issues)).not.toContain(WRONG);

    await exported(p, dir, runId);
    await p.stop();
    await expect.poll(() => processesUsing(dir), { timeout: 120_000 }).toEqual([]);
    expect(leaks(dir, [KEY])).toEqual([]);
    expect([p.log(), sent].filter((x) => x.includes(KEY))).toEqual([]);
  } finally { await close(); }
});

test("F03～F05、F10：同一專案連續三輪（強制關閉、停止、跑完），歷史都保留，機密沒有外洩", async ({ page }) => {
  test.setTimeout(LIMIT);
  const signup = goalOf("F05", "signup"), member = DEMO_ACCOUNTS.member, newcomer = DEMO_ACCOUNTS.newcomer, secrets = [KEY, member.password, newcomer.password, member.account, newcomer.account];
  const plays: Play[] = [
    { scenario: "F05", goal: signup, cases: ["uninterrupted"] }, { scenario: "F10", goal: goalOf("F10", "seat"), cases: ["secret-on-screen"] },
    { scenario: "F04", goal: goalOf("F04", "course"), cases: ["page-503"] }, { scenario: "F03", goal: goalOf("F03", "order"), cases: ["no-data"] },
  ];
  const { dir, site, claude, product: p, close } = await world("rounds", plays);
  site.setFaults(["page-503"]);
  try {
    const refs: string[] = [];
    for (const [label, { account, password }] of [["會員", member], ["新會員", newcomer]] as const) refs.push((await p.ok("POST", "/credentials", { label, username: account, password })).credentialRef);
    const { projectId, request } = await prepareProject(p, site.origin, [
      { scenario: "F05", task: "signup", name: "報名活動" }, { scenario: "F10", task: "seat", name: "查座位", login: refs[0]! }, { scenario: "F04", task: "course", name: "查課程" }, { scenario: "F03", task: "order", name: "查訂單", login: refs[1]! },
    ], refs);
    const total = PERSONAS * plays.length, tally = (v: any) => v.attempts.reduce((out: Record<string, number>, a: any) => ({ ...out, [a.scheduleStatus]: (out[a.scheduleStatus] ?? 0) + 1 }), {});
    /** 停在第一位人設報名途中。 */
    async function holdMidway(body: object): Promise<string> {
      claude.reached.clear();
      claude.state.hold = { goal: signup, turn: 5 };
      const { run: { runId } } = await p.ok("POST", "/runs", body);
      await expect.poll(() => claude.reached.has(signup), { timeout: 120_000 }).toBe(true);
      await p.until(runId, (v) => v.progress.currentActionCount === 3);
      return runId;
    }

    // 第一輪：測試中產品被強制結束，再重新啟動。
    const first = await holdMidway(request);
    await p.stop(false);
    const killed = Date.now();
    claude.state.hold = null;
    await expect.poll(() => processesUsing(dir), { message: "產品被強制結束後，測試瀏覽器也要結束", timeout: 120_000 }).toEqual([]);
    console.log(`產品被強制結束後，測試瀏覽器最慢 ${Math.round((Date.now() - killed) / 1000)} 秒內結束`);
    const asked = claude.prompts.length;
    await p.start();
    const cut = await p.ok("GET", `/runs/${first}`);
    expect(cut.run).toMatchObject({ status: "failed", stopReason: "app_interrupted" });
    expect(tally(cut)).toEqual({ interrupted: 1, not_run: total - 1 });
    await page.goto(`${p.url}/projects/${projectId}/run/${first}`);
    await expect(page.getByRole("main")).toContainText("上次本工具在測試途中關閉");
    await page.waitForTimeout(2000);
    expect(claude.prompts).toHaveLength(asked); // 沒有自動接續，也沒有自動分析
    expect((await p.ok("GET", `/runs/${first}/report`)).actions).toHaveLength(3);

    // 第二輪：由使用者停止；停止後網站與 Claude 都沒有新的請求。
    const second = await holdMidway(request);
    await page.goto(`${p.url}/projects/${projectId}/run/${second}`);
    await page.getByRole("button", { name: "停止測試" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "停止測試" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^測試已停止/, { timeout: 60_000 });
    claude.state.hold = null;
    const quiet = [claude.prompts.length, site.requests.length];
    await page.waitForTimeout(2000);
    expect([claude.prompts.length, site.requests.length]).toEqual(quiet);
    const stopped = await p.ok("GET", `/runs/${second}/report`);
    expect([stopped.run.status, stopped.completeness, stopped.analysis.status, tally(stopped)]).toEqual(["stopped", "partial", "not_started", { interrupted: 1, not_run: total - 1 }]);
    expect(matches(expected.get("F05")!, "stop-midway", stopped.attempts.find((a: any) => a.scheduleStatus === "interrupted"))).toBe(true);
    await page.getByRole("link", { name: "看部分報告" }).click();
    await expect(page.getByRole("main")).toContainText("沒有任何任務得出完成或未完成的結果");

    // 第三輪：跑完。執行錯誤與條件不足分開記錄，下一個任務照常執行。
    const third = (await p.ok("POST", "/runs", { ...request, baseRunId: second })).run.runId;
    await p.until(third, (v) => ["completed", "failed"].includes(v.run.status) && ["completed", "failed"].includes(v.run.analysisStatus));
    const report = await p.ok("GET", `/runs/${third}/report`);
    expect(claude.problems).toEqual([]);
    expect(report.run).toMatchObject({ status: "completed", comparison: { baseRunId: second, changedSettings: [] } });
    expect(wrong(compare(report, plays))).toEqual([]);
    inOrder(report, plays.length);
    // 分析確實完成，而且模型硬列的「執行錯誤」與「條件不足」問題都沒有被採用。
    expect(report.analysis).toMatchObject({ status: "completed", issues: [] });
    expect(claude.prompts.filter((x) => x.kind === "analysis").length).toBeGreaterThan(0);

    // 三輪都在，前兩輪沒有被改寫；每一輪都符合契約規則，也都能匯出。
    expect((await p.ok("GET", `/projects/${projectId}/runs`)).items.map((r: any) => r.runId)).toEqual([third, second, first]);
    expect((await p.ok("GET", `/runs/${second}/report`)).attempts).toEqual(stopped.attempts);
    for (const runId of [first, second, third]) { expect(violations(await p.ok("GET", `/runs/${runId}/report`))).toEqual([]); await exported(p, dir, runId); }
    if (process.env.UXT_SHOTS) {
      const seat = report.evidence.filter((e: any) => e.visibleText.includes("今天的座位")).at(-1);
      mkdirSync(process.env.UXT_SHOTS, { recursive: true });
      copyFileSync(join(p.data, "runs", third, "evidence", `${seat.evidenceId}.png`), join(process.env.UXT_SHOTS, "accept-f10-masked.png"));
    }
    await p.stop();
    await expect.poll(() => processesUsing(dir), { timeout: 120_000 }).toEqual([]);
    expect(leaks(dir, secrets)).toEqual([]);
    const spoken = [p.log(), JSON.stringify(claude.prompts)];
    expect(secrets.map((s) => spoken.some((x) => x.includes(s)))).toEqual(secrets.map(() => false));
  } finally { await close(); }
});
