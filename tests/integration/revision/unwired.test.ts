// 沒有可用的瀏覽器函式時，要在花費用之前就失敗。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { OpenPreviewPage } from "../../../src/server/revision/index.ts";
import { start } from "./helpers.ts";

vi.mock("../../../src/server/revision/wiring.ts", async (original) => ({ ...await original<object>(), openPreviewPage: null, previewPorts: { before: 0, after: 0 } }));

test("瀏覽器還沒接上：不開始修改，不詢問 Claude，也不留下半成品", async () => {
  const s = await start(vi.fn<OpenPreviewPage>()), { planId } = await s.confirmed();
  expect((await s.call("POST", `/change-plans/${planId}/revisions`)).code).toBe("internal_error");
  expect(s.claude.requests).toHaveLength(1);
  expect(existsSync(join(s.data, "revisions"))).toBe(false);
});
