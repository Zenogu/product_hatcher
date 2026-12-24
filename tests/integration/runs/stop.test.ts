// 停止、失敗與重新啟動：不論發生在哪個階段，已完成的結果都要留下。瀏覽器與 Claude 都是假的，其餘是真正的後端。
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { createTaskBrowser } from "../../../src/server/browser/index.ts";
import { BrowserError } from "../../../src/server/browser/errors.ts";
import { fakeBrowser } from "../runner/fake-browser.ts";
import { verdict } from "../runner/support.ts";
import { failure } from "../server/helpers.ts";
import { gate, normal, pages, PROJECT, says, start, statuses, tally } from "./helpers.ts";

const launch = vi.hoisted(() => vi.fn<typeof createTaskBrowser>());
vi.mock("../../../src/server/browser/index.ts", async (original) => ({ ...await original<object>(), createTaskBrowser: launch }));
beforeEach(() => { launch.mockReset(); });
const QUOTA = failure(402, "billing_error"), hang = () => {};
vi.setConfig({ testTimeout: 60_000 }); // 電腦忙碌時才會用到，條件成立就立刻繼續

describe("停止", () => {
  const stopped = async (t: Awaited<ReturnType<typeof start>>, runId: string) => {
    const reply = await t.call("POST", `/runs/${runId}/stop`), again = await t.call("POST", `/runs/${runId}/stop`);
    expect([reply.status, reply.body.run.status]).toEqual([202, "stopping"]);
    expect([202, 409]).toContain(again.status); // 已經停好時回 run_not_active
    if (again.status === 409) expect(again.code).toBe("run_not_active");
    const view = await t.ended(runId);
    expect(view.run).toMatchObject({ status: "stopped", stopReason: "user_stopped", error: null, analysisStatus: "not_started" });
    expect(await t.violations(runId)).toEqual([]);
    expect(t.browsers.every((b) => b.closed)).toBe(true);
    expect((await t.call("POST", `/runs/${runId}/stop`)).code).toBe("run_not_active");
    const order = t.saved(runId).flatMap((e) => (e.type === "run.status_changed" ? [e.data.status] : e.type === "attempt.status_changed" && e.data.attempt.scheduleStatus === "interrupted" ? ["interrupted"] : []));
    expect(order.filter((x) => x !== "interrupted")).toEqual(["running", "stopping", "stopped"]);
    if (order.includes("interrupted")) expect(order.indexOf("interrupted")).toBeGreaterThan(order.indexOf("stopping"));
    await new Promise((go) => setTimeout(go, 50));
    expect(t.claude.count.analyses).toBe(0);
    return view;
  };

  test("等模型回覆時停止：取消請求，之前的結果保留，其餘未執行", async () => {
    const g = gate(), t = await start(launch, { decide: (x) => { if (t.claude.decisions.length > 7) { void g.wait(); return hang; } return normal(x); } }), runId = await t.create();
    await g.arrived;
    const view = await stopped(t, runId);
    expect(statuses(view)).toEqual(["finished", "finished", "interrupted", ...Array(15).fill("not_run")]);
    expect((view.attempts as any[]).slice(0, 2).map((a) => a.outcome)).toEqual(["completed", "completed"]);
    expect((view.attempts as any[])[2]).toMatchObject({ outcome: null, judgmentStatus: "not_judged", scheduleReason: "user_stopped" });
    expect((await t.call("GET", `/projects/${PROJECT}/runs`)).body.items[0]).toMatchObject({ completeness: "partial", counts: { completed: 2, interrupted: 1, not_run: 15 }, issueCount: null });
  });

  test("操作已經送出時停止：等它結束並保存，不再有新的操作", async () => {
    const g = gate(), t = await start(launch, { script: (n) => ({ ...pages(n), act: async () => { await g.wait(); return { to: { text: "答案" } }; } }) }), runId = await t.create();
    await g.arrived;
    const reply = await t.call("POST", `/runs/${runId}/stop`);
    expect(reply.body.run.status).toBe("stopping");
    expect((await t.get(runId)).run.status).toBe("stopping"); // 操作還沒結束，不會提早顯示已停止
    g.open();
    const view = await t.ended(runId), report = (await t.call("GET", `/runs/${runId}/report`)).body;
    expect((view.attempts as any[])[0]).toMatchObject({ scheduleStatus: "interrupted", outcome: null, actionCount: 1 }); // 畫面已有答案，也不評價成敗
    expect(report.actions.map((a: any) => a.status)).toEqual(["succeeded"]);
    expect(report.completeness).toBe("partial");
    expect(await t.violations(runId)).toEqual([]);
  });

  test("判定途中停止：不補造結果", async () => {
    const g = gate(), semantic = [{ criterionId: "crt_0", description: "看到答案", check: "semantic", expected: null }] as never;
    const t = await start(launch, { tasks: [{ successCriteria: semantic }], judge: () => { void g.wait(); return hang; } }), runId = await t.create();
    await g.arrived;
    expect((await stopped(t, runId)).attempts[0]).toMatchObject({ scheduleStatus: "interrupted", outcome: null, judgment: null });
  });

  test("瀏覽器還在啟動時停止", async () => {
    const g = gate(), t = await start(launch);
    launch.mockImplementation(async () => { await g.wait(); const fake = fakeBrowser(pages(1)); t.browsers.push(fake); return fake.browser; });
    const runId = await t.create();
    await g.arrived;
    const reply = t.call("POST", `/runs/${runId}/stop`);
    expect((await reply).body.run.status).toBe("stopping");
    g.open();
    const view = await t.ended(runId);
    expect(tally(view)).toEqual({ interrupted: 1, not_run: 17 });
    expect(t.browsers.map((b) => b.closed)).toEqual([true]);
    expect(t.claude.requests).toEqual([]);
    expect(await t.violations(runId)).toEqual([]);
  });

  test("剛建立就停止：全部未執行", async () => {
    const t = await start(launch), runId = await t.create(), reply = await t.call("POST", `/runs/${runId}/stop`), view = await t.ended(runId);
    expect(reply.status).toBe(202);
    expect(view.run.status).toBe("stopped");
    expect(tally(view).finished ?? 0).toBe(0);
    expect(await t.violations(runId)).toEqual([]);
    expect((await t.ended(await t.create())).run.status).toBe("completed"); // 之後可以再開始
  });
});

describe("失敗時保留已完成的結果", () => {
  test("額度用完：整輪停止，不再呼叫模型", async () => {
    const t = await start(launch, { decide: (x) => (t.claude.decisions.length > 6 ? (r) => QUOTA(r, null as never) : normal(x)) }), runId = await t.create(), view = await t.ended(runId);
    expect(view.run).toMatchObject({ status: "failed", stopReason: "run_failed", error: { code: "model_quota_exceeded" }, analysisStatus: "not_started" });
    expect((view.attempts as any[]).slice(0, 4).map((a) => [a.scheduleStatus, a.outcome, a.scheduleReason])).toEqual([["finished", "completed", null], ["finished", "completed", null], ["finished", "execution_error", null], ["not_run", null, "run_failed"]]);
    expect(t.claude.requests).toHaveLength(7);
    expect(await t.violations(runId)).toEqual([]);
  });

  test("瀏覽器當掉一次：那個任務是執行錯誤，換新的瀏覽器繼續", async () => {
    const more = { startConditions: { session: "continue" as const } };
    const t = await start(launch, { tasks: [{}, {}, more], script: (n) => (n === 2 ? { ...pages(n), act: () => ({ blank: true, fail: { status: "unknown", code: "browser_error" }, stopReason: "browser_crashed" }) } : pages(n)), judge: () => says(verdict([])) });
    const runId = await t.create({}), view = await t.ended(runId);
    expect((view.attempts as any[]).slice(0, 4).map((a) => a.outcomeReason)).toEqual(["success_criteria_met", "browser_crashed", "start_state_not_reached", "success_criteria_met"]);
    expect(view.run.status).toBe("completed");
    expect(t.browsers.every((b) => b.closed)).toBe(true);
    expect(await t.violations(runId)).toEqual([]);
  });

  test("連續三個執行錯誤就中止；中間有正常結果則重新計算", async () => {
    let n = 0;
    const t = await start(launch, { open: async () => { n++; if (n !== 3) throw new BrowserError("browser_tool_failed"); return fakeBrowser(pages(n)).browser; } });
    const runId = await t.create(), view = await t.ended(runId);
    expect((view.attempts as any[]).slice(0, 7).map((a) => a.outcome)).toEqual(["execution_error", "execution_error", "completed", "execution_error", "execution_error", "execution_error", null]);
    expect(view.run).toMatchObject({ status: "failed", error: { code: "browser_tool_failed" } });
    expect(view.run.error!.message).toContain("連續 3 個任務");
    expect(await t.violations(runId)).toEqual([]);
  });

  test("存檔失敗：已完成的結果還在；磁碟恢復後補存最後狀態", async () => {
    let restore = () => {};
    const t = await start(launch, { decide: (x) => { if (t.claude.decisions.length === 8) restore = t.breakDisk(runId); return normal(x); } }), runId = await t.create(), stream = await t.listen(runId);
    const view = await t.ended(runId);
    expect(view.run).toMatchObject({ status: "failed", stopReason: "run_failed", error: { code: "storage_failed" } });
    expect(statuses(view)).toEqual(["finished", "finished", "finished", ...Array(15).fill("not_run")]);
    expect((view.attempts as any[]).slice(0, 2).map((a) => a.outcome)).toEqual(["completed", "completed"]);
    await vi.waitFor(() => expect(stream.state.closed).toBe(true)); // 事件送不出去，讓畫面重新讀取
    expect((await t.call("GET", `/runs/${runId}/events`)).code).toBe("internal_error");
    expect((await t.call("POST", `/runs/${runId}/stop`)).code).toBe("run_not_active");
    restore();
    expect((await t.get(runId)).run.status).toBe("failed");
    expect(JSON.parse(readFileSync(t.path(runId, "run.json"), "utf8")).status).toBe("failed");
    expect(await t.violations(runId)).toEqual([]);
    expect((await t.ended(await t.create())).run.status).toBe("completed");
  });
});

describe("重新啟動", () => {
  test("產品關閉時停下測試並關閉瀏覽器；再次啟動後標為中斷，結果保留，不自動重跑", async () => {
    const g = gate(), t = await start(launch, { decide: (x) => { if (t.claude.decisions.length > 5) { void g.wait(); return hang; } return normal(x); } }), runId = await t.create();
    await g.arrived;
    const { lastEventSeq } = await t.get(runId), stream = await t.listen(runId, { after: lastEventSeq }), asked = t.claude.requests.length;
    await t.restart();
    await vi.waitFor(() => expect(stream.state.closed).toBe(true));
    expect(t.browsers.every((b) => b.closed)).toBe(true);
    const view = await t.get(runId);
    expect(view.run).toMatchObject({ status: "failed", stopReason: "app_interrupted", error: { code: "app_interrupted" } });
    expect(statuses(view)).toEqual(["finished", "interrupted", ...Array(16).fill("not_run")]);
    expect((view.attempts as any[])[0].outcome).toBe("completed");
    expect((view.attempts as any[])[1]).toMatchObject({ scheduleReason: "app_interrupted", outcome: null, actionCount: 1 });
    expect(view.progress).toMatchObject({ stage: "ended", counts: { finished: 1, interrupted: 1, not_run: 16, running: 0, pending: 0 } });
    expect(await t.violations(runId)).toEqual([]);
    const again = await t.listen(runId, { lastEventId: lastEventSeq }); // 畫面重連後收到中斷
    await again.until(view.lastEventSeq);
    expect(again.events[0]!.eventSeq).toBe(lastEventSeq + 1);
    expect(again.events.at(-1)).toMatchObject({ type: "run.status_changed", data: { status: "failed", stopReason: "app_interrupted" } });
    expect(t.claude.requests).toHaveLength(asked);
    expect(launch).toHaveBeenCalledTimes(2);
  });
});
