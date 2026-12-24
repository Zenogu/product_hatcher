// 真正的瀏覽器連線、真正的斷線。
import { expect, test, type Page } from "@playwright/test";
import type { RunFeed } from "../../src/web/api/run-events.ts";
import { bundle } from "../fixtures/web/bundle.ts";
import { startRunServer } from "../fixtures/web/run-server.ts";

type Local = Awaited<ReturnType<typeof startRunServer>>;
type Exposed = { page: { feed: RunFeed | null; updates: string[]; stop: () => void } };
let script: string, server: Local;
test.beforeAll(async () => { ({ js: script } = await bundle("./run-page.ts")); });
test.beforeEach(async ({ page }) => { server = await startRunServer(script); server.state.latest = 2; await page.goto(server.url); await expect.poll(() => connection(page)).toBe("live"); });
test.afterEach(() => server.close());

const connection = (page: Page) => page.evaluate(() => (window as unknown as Exposed).page.feed?.connection);
const seq = (page: Page) => page.evaluate(() => (window as unknown as Exposed).page.feed?.view?.lastEventSeq);

test("先讀取狀態再連線；斷線期間的事件由瀏覽器帶序號補讀", async ({ page }) => {
  expect(server.seen).toEqual({ reads: 1, connections: [{ after: "2", lastEventId: null }] });
  server.advance(4);
  await expect.poll(() => seq(page)).toBe(4);

  server.drop();
  server.advance(8); // 斷線期間又發生 4 筆
  await expect.poll(() => seq(page)).toBe(8);
  expect(await page.evaluate(() => (window as unknown as Exposed).page.updates)).toContain("reconnecting");
  expect(server.seen.connections.at(-1)).toEqual({ after: "2", lastEventId: "4" });
  expect(server.seen.reads).toBe(1); // 補讀就夠了，不必整份重讀
  expect(await page.evaluate(() => (window as unknown as Exposed).page.feed!.view!.run.status)).toBe("stopped");
});

test("漏了一筆就重新讀取完整狀態", async ({ page }) => {
  server.state.skip = 3;
  server.advance(4);
  await expect.poll(() => server.seen.reads).toBe(2);
  await expect.poll(() => seq(page)).toBe(4);
  await expect.poll(() => server.seen.connections.at(-1)?.after).toBe("4");
});

test("後端出錯使瀏覽器放棄重連時，保留最後狀態並自行恢復", async ({ page }) => {
  server.state.mode = "error";
  server.drop();
  await expect.poll(() => connection(page)).toBe("reconnecting");
  expect(await seq(page)).toBe(2);
  server.state.mode = "ok";
  server.advance(5);
  await expect.poll(() => seq(page), { timeout: 10_000 }).toBe(5);
  await expect.poll(() => connection(page)).toBe("live");
});

test("離開頁面時關閉連線", async ({ page }) => {
  expect(server.openStreams()).toBe(1);
  await page.evaluate(() => (window as unknown as Exposed).page.stop());
  await expect.poll(() => server.openStreams()).toBe(0);
});
