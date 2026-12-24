// 事件補送、進度計數、預設限制與設定比較。
import { describe, expect, test } from "vitest";
import { createFeed, frame } from "../../../src/server/runs/feed.ts";
import { progressOf } from "../../../src/server/runs/service.ts";
import { changedSettings, defaultLimits } from "../../../src/server/runs/setup.ts";
import { validator } from "../../../src/shared/contracts.ts";
import type { RunEvent } from "../../../src/shared/generated/run-event.schema.d.ts";
import { example } from "../../integration/server/helpers.ts";

const event = (eventSeq: number, runId = "run_a") => ({ schemaVersion: "1.2.0", eventSeq, runId, occurredAt: "2026-12-25T00:00:00Z", type: "analysis.status_changed", data: { status: "running", message: "第一行\n第二行" } }) as RunEvent;

describe("補送", () => {
  test("讀檔期間發生的事件接在後面，不漏、不重複、不跳號", async () => {
    let give!: (events: RunEvent[]) => void;
    const feed = createFeed(() => new Promise((go) => { give = go; })), got: number[] = [], following = feed.follow("run_a", 1, (e) => got.push(e.eventSeq));
    feed.publish(event(4)); // 讀到的檔案可能已經包含這一筆
    feed.publish(event(5));
    feed.publish(event(9, "run_b"));
    give([1, 2, 3, 4].map((n) => event(n)));
    const cancel = await following;
    feed.publish(event(5));
    feed.publish(event(6));
    expect(got).toEqual([2, 3, 4, 5, 6]);
    cancel();
    feed.publish(event(7));
    expect(got).toEqual([2, 3, 4, 5, 6]);
  });
  test("讀檔失敗就取消登記", async () => {
    const got: RunEvent[] = [], feed = createFeed(async () => { throw new Error("壞掉"); });
    await expect(feed.follow("run_a", 0, (e) => got.push(e))).rejects.toThrow("壞掉");
    feed.publish(event(1));
    expect(got).toEqual([]);
  });
  test("內容有換行也只佔一行", () => {
    const lines = frame(event(3)).split("\n");
    expect(lines.slice(0, 2)).toEqual(["id: 3", "event: analysis.status_changed"]);
    expect(lines.slice(3)).toEqual(["", ""]);
    expect(JSON.parse(lines[2]!.slice(6))).toEqual(event(3));
  });
});

test("預設限制取自契約，與範例相同", () => {
  expect(validator("common.schema.json#/$defs/limits")(defaultLimits())).toBe(true);
  expect(defaultLimits()).toEqual(example("run_full/run.json").run.snapshot.limits);
});

test("進度計數由任務狀態計算", () => {
  const { attempts } = example("run_stopped/run.json"), last = { stage: "ended", currentAttemptId: null, currentActionCount: null, currentMaxActions: null } as const;
  const { counts, stage } = progressOf(attempts, last);
  expect(stage).toBe("ended");
  expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(attempts.length);
  expect(counts.interrupted).toBe(1);
  expect(progressOf(attempts, null).stage).toBe("waiting");
});

test("設定比較只列出真的不同的項目", () => {
  const { snapshot } = example("run_full/run.json").run, revised = example("run_revised/run.json").run.snapshot;
  const change = (edit: (s: any) => void) => { const next = structuredClone(snapshot); edit(next); return changedSettings(snapshot, next); };
  expect(change(() => {})).toEqual([]);
  expect(changedSettings(snapshot, revised)).toEqual(["test_target"]);
  expect(change((s) => { s.project.name = "新名稱"; s.project.version = 9; s.personaSet.version = 9; })).toEqual([]); // 改名與版本號不算設定不同
  expect(change((s) => { s.project.url = "http://127.0.0.1:9/"; s.personaSet.personas[0].goal = "別的"; s.taskSpecification.tasks[0].maxActions = 7; })).toEqual(["project_url", "personas", "tasks"]);
  expect(change((s) => { s.model.steps["action-decision"].effort = "low"; })).toEqual(["model"]);
  expect(change((s) => { s.model.steps["action-decision"].promptVersion = "action-decision-9.0.0"; s.browser.browserVersion = "x"; })).toEqual(["prompts", "browser"]);
});
