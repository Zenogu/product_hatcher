// 準備階段接上真實瀏覽器與示範站；只有 Claude 是假的。
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { startDemoSite, type DemoSite } from "../../../demo-site/server.ts";
import { openPage } from "../../../src/server/prep/open-page.ts";
import type { Seen } from "../server/helpers.ts";
import { draft, personaDraft, start, taskDraft } from "./helpers.ts";

let site: DemoSite;
beforeAll(async () => { site = await startDemoSite(); });
afterAll(() => site.close());
beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-FAKE-PREP-TEST"); });

test("真的開啟示範站：檢查網址、取回截圖，並用畫面產生人設與任務", { timeout: 180_000 }, async () => {
  const s = await start(vi.fn(openPage), [draft(personaDraft()), draft(taskDraft())]);
  const id = await s.project({ url: site.url("F01") }), at = `/projects/${id}`;
  expect((await s.call("POST", `${at}/access-check`)).body.accessCheck).toMatchObject({ status: "reachable", finalUrl: site.url("F01") });
  expect(await s.call("GET", `${at}/access-check/screenshot`)).toMatchObject({ status: 200 });

  await s.confirmedPersonas(id);
  expect((await s.call("POST", `${at}/task-spec/generate`, { baseVersion: null })).status).toBe(201);
  const [first] = s.claude.requests as [Seen], [image, text] = first.body.messages[0].content;
  expect(text.text).toContain("今天想讀什麼？");
  const png = Buffer.from(image.source.data, "base64");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 800]);
});

test("示範站斷線時照實回報，不呼叫 Claude", { timeout: 120_000 }, async () => {
  site.setFaults(["site-disconnect"]);
  const s = await start(vi.fn(openPage)), id = await s.project({ url: site.url("F04") });
  expect(await s.call("POST", `/projects/${id}/persona-set/generate`, { baseVersion: null })).toMatchObject({ code: "site_unreachable" });
  expect((await s.call("GET", `/projects/${id}`)).body.accessCheck).toMatchObject({ status: "unreachable", screenshotPath: null });
  expect(s.claude.requests).toHaveLength(0);
});
