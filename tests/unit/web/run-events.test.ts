// 用假的連線逐步控制時機；真正的瀏覽器連線在 tests/e2e/run-events.spec.ts。
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { applyEvent, followRun, type RunFeed } from "../../../src/web/api/run-events.ts";
import { contractError, RUN_EVENTS, runViewAt } from "../../fixtures/web/contract.ts";

class FakeSource extends EventTarget {
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  onopen?: () => void;
  onerror?: () => void;
  readonly url: string;
  constructor(url: string) { super(); this.url = url; FakeSource.all.push(this); }
  close() { this.readyState = 2; }
  send(seq: number, data = JSON.stringify(RUN_EVENTS[seq - 1])) { if (this.readyState !== FakeSource.CLOSED) this.dispatchEvent(new MessageEvent(RUN_EVENTS[seq - 1]!.type, { data })); }
}
let latest: number, feed: RunFeed, stop: () => void, reads: () => number;
const source = () => FakeSource.all.at(-1)!;
const settle = () => vi.advanceTimersByTimeAsync(0);
const answer = (make: () => Response) => { const fake = vi.fn(async () => make()); vi.stubGlobal("fetch", fake); reads = () => fake.mock.calls.length; };
const start = async () => { stop = followRun("run_stopped", (next) => { feed = next; }); await settle(); };

beforeEach(() => {
  vi.useFakeTimers(); FakeSource.all = []; latest = 0; stop = () => {};
  vi.stubGlobal("EventSource", FakeSource);
  answer(() => Response.json(runViewAt(latest)));
});
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("先讀取狀態，再從最後序號之後接收", async () => {
  latest = 2; await start();
  expect(source().url).toBe("/api/v1/runs/run_stopped/events?after=2");
  source().onopen!();
  source().send(3);
  expect(feed).toMatchObject({ connection: "live", view: { lastEventSeq: 3 } });
  expect(feed.recentActions).toHaveLength(1);
});

test("重複與過期的事件不重複計算", async () => {
  latest = 2; await start();
  source().send(3); source().send(3); source().send(1);
  expect(feed.view!.lastEventSeq).toBe(3);
  expect(feed.recentActions).toHaveLength(1);
  expect(reads()).toBe(1);
});

test("跳號時重新讀取，並關閉舊連線", async () => {
  await start();
  const old = source();
  old.send(1); latest = 5; old.send(5); await settle();
  expect(old.readyState).toBe(FakeSource.CLOSED);
  expect(reads()).toBe(2);
  expect(source().url).toMatch(/after=5$/);
  expect(feed.view!.lastEventSeq).toBe(5);
});

test("一直跳號時會放慢，不會連續猛打後端", async () => {
  await start();
  for (let i = 0; i < 5; i++) { source().send(5); await settle(); }
  expect(reads()).toBe(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(reads()).toBe(3);
});

test("內容壞掉時重新讀取", async () => {
  await start();
  source().send(1, "{"); await vi.advanceTimersByTimeAsync(1000);
  expect(reads()).toBe(2);
});

test("瀏覽器自己重連時只改狀態；瀏覽器放棄時重新讀取", async () => {
  await start();
  source().onopen!(); source().readyState = 0; source().onerror!();
  expect(feed.connection).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(reads()).toBe(1);
  source().onopen!();
  expect(feed.connection).toBe("live");
  source().readyState = 2; source().onerror!(); await vi.advanceTimersByTimeAsync(1000);
  expect(reads()).toBe(2);
  expect(FakeSource.all).toHaveLength(2);
});

test("後端沒有啟動：保留最後狀態並持續重試，恢復後接上", async () => {
  await start();
  answer(() => { throw new TypeError("refused"); });
  source().readyState = 2; source().onerror!(); await vi.advanceTimersByTimeAsync(1000);
  expect(feed).toMatchObject({ connection: "reconnecting", error: { code: "offline" }, view: { lastEventSeq: 0 } });
  latest = 4; answer(() => Response.json(runViewAt(latest)));
  await vi.advanceTimersByTimeAsync(5000);
  expect(feed).toMatchObject({ error: null, view: { lastEventSeq: 4 } });
});

test("找不到這一輪就停止，不再重試", async () => {
  const { status, body } = contractError("not_found");
  answer(() => Response.json(body, { status }));
  await start(); await vi.advanceTimersByTimeAsync(60_000);
  expect(feed).toMatchObject({ connection: "closed", error: { code: "not_found" } });
  expect(reads()).toBe(1);
  expect(FakeSource.all).toHaveLength(0);
});

test("離開後關閉連線，也取消等待中的重試", async () => {
  await start();
  source().readyState = 2; source().onerror!(); stop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reads()).toBe(1);
  await start(); stop();
  expect(source().readyState).toBe(FakeSource.CLOSED);
});

test("每種事件都更新到對應的欄位", () => {
  const view = RUN_EVENTS.reduce(applyEvent, runViewAt(0));
  const last = <T extends string>(type: T) => RUN_EVENTS.filter((e) => e.type === type).at(-1)!.data as Record<string, any>;
  expect(view.lastEventSeq).toBe(RUN_EVENTS.length);
  expect(view.run).toMatchObject({ status: "stopped", stopReason: "user_stopped" });
  expect(view.progress).toEqual(last("progress.updated"));
  const { attempt } = last("attempt.status_changed");
  expect(view.attempts.find((a) => a.attemptId === attempt.attemptId)).toEqual(attempt);
  const analysis = { ...RUN_EVENTS[0]!, eventSeq: 9, type: "analysis.status_changed", data: { status: "running", message: null } } as (typeof RUN_EVENTS)[number];
  expect(applyEvent(view, analysis).run.analysisStatus).toBe("running");
});
