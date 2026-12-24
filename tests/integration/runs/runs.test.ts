// 六位人設 × 三個任務的排程、快照、開始前的檢查與進度事件。瀏覽器與 Claude 都是假的，其餘是真正的後端。
import type { ServerResponse } from "node:http";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { createTaskBrowser } from "../../../src/server/browser/index.ts";
import { example, failure } from "../server/helpers.ts";
import { gate, normal, ORIGIN, pages, PERSONAS, PROJECT, start, taskSpec, tally, type Turn } from "./helpers.ts";

const launch = vi.hoisted(() => vi.fn<typeof createTaskBrowser>());
vi.mock("../../../src/server/browser/index.ts", async (original) => ({ ...await original<object>(), createTaskBrowser: launch }));
beforeEach(() => { launch.mockReset(); });
const hang = () => {}, broke = () => (r: ServerResponse) => failure(402, "billing_error")(r, null as never); // 額度用完：最快結束一輪的方式
vi.setConfig({ testTimeout: 60_000 }); // 電腦忙碌時才會用到，條件成立就立刻繼續

describe("正常跑完", () => {
  test("6 人 × 3 任務依序執行，紀錄符合全部契約規則，最後自動分析一次", async () => {
    const t = await start(launch), runId = await t.create(), stream = await t.listen(runId, { after: 0 }), view = await t.ended(runId);
    expect(view.run).toMatchObject({ status: "completed", stopReason: null, error: null });
    expect(tally(view)).toEqual({ finished: 18 });
    expect((view.attempts as any[]).every((a) => a.outcome === "completed")).toBe(true);
    expect((view.attempts as any[]).map((a) => a.order)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    expect((view.attempts as any[]).map((a) => a.personaId)).toEqual(PERSONAS.flatMap((p) => [p.personaId, p.personaId, p.personaId]));
    await t.until(runId, (v) => v.run.analysisStatus === "completed");
    expect(await t.violations(runId)).toEqual([]);
    expect(t.claude.count).toEqual({ judgments: 0, analyses: 1 });
    // 任務一個接一個，沒有重疊。
    const running = t.saved(runId).flatMap((e) => (e.type === "attempt.status_changed" ? [[e.data.attempt.order, e.data.attempt.scheduleStatus]] : []));
    expect(running).toEqual(Array.from({ length: 18 }, (_, i) => [[i + 1, "running"], [i + 1, "finished"]]).flat());
    // 分析的事件也走同一條連線，內容與檔案相同。
    await stream.until(t.saved(runId).length);
    expect(stream.events).toEqual(t.saved(runId));
    expect(stream.events.filter((e) => e.type === "analysis.status_changed").map((e) => e.data)).toMatchObject([{ status: "running" }, { status: "completed" }]);
    expect((await t.get(runId)).lastEventSeq).toBe(stream.events.at(-1)!.eventSeq);
    expect(stream.state.closed).toBe(false);
    const { items } = (await t.call("GET", `/projects/${PROJECT}/runs`)).body;
    expect(items).toMatchObject([{ runId, status: "completed", completeness: "full", issueCount: 0, baseRunId: null, counts: { completed: 18, pending: 0 } }]);
  });

  test("每位人設的每個任務都是新的瀏覽器與新的對話，看不到其他人的內容", async () => {
    const t = await start(launch), runId = await t.create();
    await t.ended(runId);
    expect(t.browsers).toHaveLength(18);
    expect(t.browsers.every((b) => b.closed && b.scopes.length === 1)).toBe(true);
    const talks = Map.groupBy(t.claude.decisions, (d) => d.goal + d.persona);
    expect(talks.size).toBe(18);
    for (const turns of talks.values()) {
      expect(turns.map((x) => x.turn)).toEqual([1, 2, 3]);
      const sent = JSON.stringify(turns.map((x) => x.body)), own = t.browsers.findIndex((b) => sent.includes(`瀏覽器${t.browsers.indexOf(b) + 1}號`));
      expect(new Set(sent.match(/瀏覽器\d+號/g)).size).toBe(1);
      expect(t.browsers[own]!.scopes[0]!.personaId).toBe(turns[0]!.persona);
      expect(PERSONAS.filter((p) => sent.includes(p.name)).map((p) => p.personaId)).toEqual([turns[0]!.persona]);
    }
  });

  test("session 為 continue 時同一位人設沿用瀏覽器，換人設就換新的", async () => {
    const more = { startConditions: { session: "continue" as const } }, t = await start(launch, { tasks: [{}, more, more] }), runId = await t.create(), view = await t.ended(runId);
    expect(view.run.status).toBe("completed");
    expect(t.browsers.map((b) => b.scopes.map((s) => s.personaId))).toEqual(PERSONAS.map((p) => [p.personaId, p.personaId, p.personaId]));
    expect(t.browsers.every((b) => b.closed)).toBe(true);
  });

  test("前置任務沒完成就略過後面的任務，不開瀏覽器也不問模型", async () => {
    const giveUp = { name: "finish_task", input: { claim: "blocked", explanation: "缺少資料" } };
    const t = await start(launch, {
      tasks: [{ taskId: "tsk_01" }, { startConditions: { prerequisiteTaskIds: ["tsk_01"] } }, {}],
      decide: (x: Turn) => (x.goal.includes(taskSpec().tasks[0].goal) && x.turn === 2 ? giveUp : normal(x)),
      judge: () => (r) => { r.writeHead(500).end(); },
      script: pages,
    });
    const runId = await t.create({ limits: { ...example("run_full/run.json").run.snapshot.limits, maxModelRetries: 0, maxConsecutiveExecutionErrors: 30 } }), view = await t.ended(runId);
    expect((view.attempts as any[]).slice(0, 3).map((a) => [a.outcome, a.outcomeReason])).toEqual([["execution_error", "model_unavailable"], ["blocked_precondition", "prerequisite_task_not_completed"], ["completed", "success_criteria_met"]]);
    expect(view.run.status).toBe("completed");
    expect(t.browsers).toHaveLength(12);
    expect(await t.violations(runId)).toEqual([]);
  });
});

describe("快照與開始前的檢查", () => {
  test("設定完整凍結；開始後修改專案不影響這一輪", async () => {
    const g = gate(), t = await start(launch, { decide: async (x) => { await g.wait(); return normal(x); } }), runId = await t.create();
    await g.arrived;
    const before = (await t.get(runId)).run;
    expect(before.snapshot).toMatchObject({
      target: { kind: "project_url" }, project: { version: 1, accessCheck: null }, personaSet: { version: 1, status: "confirmed" }, taskSpecification: { version: 1, status: "confirmed" },
      limits: { maxConsecutiveExecutionErrors: 3, attemptTimeoutMs: 1_200_000 }, browser: { playwrightVersion: "1.66.1", viewport: { width: 1280, height: 800 } },
      model: { modelId: "claude-opus-5-6", verification: "candidate", steps: { "action-decision": { effort: "medium", maxTokens: 8000 }, "outcome-judgment": { effort: "high", maxTokens: 16000 } } },
    });
    expect(before.snapshot.browser.browserVersion).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    const changed = await fetch(`http://127.0.0.1:${t.port}/api/v1/projects/${PROJECT}`, { method: "PATCH", headers: { origin: `http://127.0.0.1:${t.port}`, "x-uxt-request": "1", "content-type": "application/json" }, body: JSON.stringify({ baseVersion: 1, summary: "完全不同的簡介" }) });
    expect(changed.status).toBe(200);
    g.open();
    const after = (await t.ended(runId)).run;
    expect([after.snapshot, after.snapshotSha256]).toEqual([before.snapshot, before.snapshotSha256]);
    expect((await t.call("POST", "/runs", t.request())).code).toBe("version_conflict"); // 人設變成第 2 版草稿
  });

  test("不能開始時回契約的錯誤碼，也不留下紀錄", async () => {
    const t = await start(launch), code = async (over: object) => (await t.call("POST", "/runs", t.request(over))).code;
    expect(await code({ projectId: "prj_none" })).toBe("not_found");
    expect(await code({ baseRunId: "run_none" })).toBe("not_found");
    expect(await code({ personaSetVersion: 2 })).toBe("version_conflict");
    expect(await code({ taskSpecVersion: 2 })).toBe("version_conflict");
    expect(await code({ target: { kind: "project_url", previewOrigin: ORIGIN } })).toBe("validation_failed");
    const { limits } = example("run_full/run.json").run.snapshot;
    expect(await code({ limits: { ...limits, idleReminderAfterTurns: 5 } })).toBe("validation_failed");
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(await code({})).toBe("api_key_missing");
    for (const path of ["/runs/run_none", "/runs/run_none/events", "/projects/prj_none/runs"]) expect((await t.call("GET", path)).code).toBe("not_found");
    expect((await t.call("POST", "/runs/run_none/stop")).code).toBe("not_found");
    expect(t.runFolders()).toEqual([]);
    expect(t.claude.requests).toEqual([]);
  });

  test.each([
    ["人設還是草稿", "persona_set_not_confirmed", { persona: { status: "draft", confirmation: null } }],
    ["任務還是草稿", "task_spec_not_confirmed", { tasks: { status: "draft", confirmation: null } }],
    ["任務需要重新確認", "task_spec_needs_review", { tasks: { status: "needs_review" } }],
    ["測試帳號已被刪除", "credential_missing", { login: true }],
  ] as [string, string, { persona?: object; tasks?: object; login?: boolean }][])("%s → %s", async (_, code, { persona, tasks, login }) => {
    const t = await start(launch, { seed: (put) => {
      if (persona) put(`projects/${PROJECT}/persona-sets/v1.json`, { ...example("persona-set.confirmed.json"), ...persona });
      const spec = taskSpec(login ? [{ startConditions: { login: "logged_in", credentialRef: "cred_gone" } }] : []);
      put(`projects/${PROJECT}/task-specs/v1.json`, { ...spec, ...tasks });
    } });
    expect((await t.call("POST", "/runs", t.request())).code).toBe(code);
    expect(t.runFolders()).toEqual([]);
  });

  test("同時只能有一輪；連按兩次也只會開始一輪", async () => {
    const t = await start(launch, { decide: () => hang }), made = await Promise.all([t.call("POST", "/runs", t.request()), t.call("POST", "/runs", t.request())]);
    expect(made.map((m) => m.status).sort()).toEqual([201, 409]);
    expect(made.find((m) => m.status === 409)!.code).toBe("run_already_active");
    expect(made.find((m) => m.status === 201)!.body).toMatchObject({ run: { status: "pending" }, progress: { stage: "waiting", counts: { pending: 18 } }, lastEventSeq: 0 });
    expect(t.runFolders()).toHaveLength(1);
  });

  test("一看到結束就馬上再開始，不會被剛結束的那一輪擋住", async () => {
    const t = await start(launch, { decide: broke }), codes: number[] = [];
    let runId = await t.create();
    for (let i = 0; i < 5; i++) {
      while ((await t.get(runId)).run.status !== "failed");
      const next = await t.call("POST", "/runs", t.request());
      codes.push(next.status);
      if (next.status !== 201) break;
      runId = next.body.run.runId;
    }
    expect(codes).toEqual(Array(5).fill(201));
    await t.ended(runId);
  });

  test("重測會建立新的一輪，並列出和上一輪不同的設定", async () => {
    const t = await start(launch, { decide: broke }), first = await t.create();
    await t.ended(first);
    const { limits } = (await t.get(first)).run.snapshot, second = await t.create({ baseRunId: first, limits: { ...limits, extraModelTurns: 11 } }), view = await t.ended(second);
    expect(view.run.comparison).toEqual({ baseRunId: first, changedSettings: ["limits"] });
    expect(await t.violations(second)).toEqual([]);
    const third = await t.create({ baseRunId: first });
    expect((await t.ended(third)).run.comparison).toEqual({ baseRunId: first, changedSettings: [] });
    expect((await t.call("GET", `/projects/${PROJECT}/runs`)).body.items.map((r: any) => r.runId)).toEqual([third, second, first]);
  });
});

describe("進度事件", () => {
  test("斷線重連只補送沒收到的；標頭優先於 after；同時多條連線內容相同", async () => {
    const g = gate(), t = await start(launch, { decide: async (x) => { if (t.claude.decisions.length === 10) await g.wait(); return normal(x); } }), runId = await t.create(), first = await t.listen(runId, { after: 0 });
    await g.arrived;
    await first.until(8);
    first.close();
    const got = first.events.at(-1)!.eventSeq;
    expect(first.events.map((e) => e.eventSeq)).toEqual(Array.from({ length: got }, (_, i) => i + 1));
    const again = await t.listen(runId, { after: 0, lastEventId: got }), other = await t.listen(runId, { after: 3 });
    g.open();
    await t.until(runId, (v) => v.run.analysisStatus === "completed");
    const all = t.saved(runId);
    await Promise.all([again.until(all.length), other.until(all.length)]);
    expect([...first.events, ...again.events]).toEqual(all);
    expect(other.events).toEqual(all.slice(3));
  });

  test("連線時機不影響順序：執行中不斷新開的連線都沒有漏掉或重複", async () => {
    const t = await start(launch), runId = await t.create(), streams = [];
    while (!["completed"].includes((await t.get(runId)).run.status)) streams.push(await t.listen(runId));
    await t.until(runId, (v) => v.run.analysisStatus === "completed");
    const all = t.saved(runId);
    expect(streams.length).toBeGreaterThan(3);
    for (const s of streams) { await s.until(all.length); expect(s.events.map((e) => e.eventSeq)).toEqual(all.map((e) => e.eventSeq)); }
  });

  test("事件送出時，檔案裡已經有相同內容；格式與標頭正確", async () => {
    const t = await start(launch), runId = await t.create(), stream = await t.listen(runId);
    expect(stream.response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(stream.response.headers.get("cache-control")).toBe("no-store");
    let checked = 0;
    while (stream.events.at(-1)?.type !== "analysis.status_changed") {
      const seen = stream.events.length;
      if (seen > checked) { const lines = t.saved(runId); for (const e of stream.events.slice(checked, seen)) expect(lines[e.eventSeq - 1]).toEqual(e); checked = seen; }
      await new Promise((go) => setTimeout(go, 5));
    }
    expect(checked).toBeGreaterThan(20);
    expect((await t.call("GET", `/runs/${runId}/events?after=-1`)).code).toBe("validation_failed");
    expect((await t.call("GET", `/runs/${runId}/events?after=x`)).code).toBe("validation_failed");
    expect((await t.call("HEAD", `/runs/${runId}/events`)).status).toBe(404); // 不會占住連線
  });
});
