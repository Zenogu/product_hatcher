// 修改前後的截圖接上真實瀏覽器；只有 Claude 是假的。
import { expect, test, vi } from "vitest";
import { openPreviewPage } from "../../../src/server/browser/index.ts";
import type { OpenPreviewPage } from "../../../src/server/revision/index.ts";
import { contents, editsAnswer, FIX, planAnswer, planItem, start } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPreviewPage>());
vi.mock("../../../src/server/revision/wiring.ts", async (original) => ({ ...await original<object>(), openPreviewPage: open, previewPorts: { before: 0, after: 0 } }));

async function revise(...handlers: Parameters<typeof start>[1] & {}) {
  const s = await start(open, handlers), original = contents(s.site);
  open.mockImplementation(openPreviewPage);
  const { planId } = await s.confirmed(), made = await s.call("POST", `/change-plans/${planId}/revisions`), at = `/revisions/${made.body.revisionId}`;
  await vi.waitFor(async () => { expect((await s.call("GET", at)).body.status).toMatch(/^(ready|failed)$/); }, { timeout: 240_000, interval: 250 });
  const revision = (await s.call("GET", at)).body;
  expect(contents(s.site)).toEqual(original);
  return { s, at, revision };
}

test("真的拍下前後畫面：改了按鈕顏色的那一頁有改變，其他頁相同", { timeout: 300_000 }, async () => {
  const { s, at, revision } = await revise(planAnswer([planItem({ files: ["style.css"] })]), editsAnswer({ path: "style.css", oldText: "#999", newText: "#c00" }));
  expect(revision).toMatchObject({ status: "ready", error: null });
  expect(revision.checks.map((c: any) => [c.name, c.status])).toContainEqual(["launch", "passed"]);
  expect(revision.pageComparisons.map((p: any) => [p.pagePath, p.visualChange])).toEqual(expect.arrayContaining([["events/1.html", "changed"], ["index.html", "same"]]));
  for (const { comparisonId } of revision.pageComparisons) for (const side of ["before", "after"]) {
    const { status, body } = await s.call("GET", `${at}/captures/${comparisonId}/${side}`);
    expect([status, body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual([200, 1280, 800]);
  }
});

test("修改讓網頁一打開就跳走：判定失敗並說明是哪一頁", { timeout: 300_000 }, async () => {
  const { revision } = await revise(planAnswer([planItem({ approach: "改正事件名稱，並前往 https://example.com/" })]), editsAnswer(FIX, { path: "app.js", oldText: "function goConfirm() {", newText: "location.href = 'https://example.com/';\nfunction goConfirm() {" }));
  expect(revision).toMatchObject({ status: "failed", error: { code: "check_failed", message: expect.stringContaining("events/1.html 自動離開了預覽") } });
  expect(revision.checks).toContainEqual(expect.objectContaining({ name: "launch", status: "failed" }));
});
