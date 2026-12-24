// 執行畫面接上真正的進度連線：真的送事件、真的斷線與重新整理。資料來自契約範例，不是真正的執行器。
import { expect, test } from "@playwright/test";
import { SETTINGS } from "../fixtures/web/contract.ts";
import { mockApi, ok } from "../fixtures/web/mock-api.ts";
import { samplePng } from "../fixtures/web/png.ts";
import { personas, project, tasks } from "../fixtures/web/prep-data.ts";
import { startRunServer } from "../fixtures/web/run-server.ts";
import { watch } from "./helpers.ts";

test("真的斷線、補讀、重新整理，畫面都和後端一致", async ({ page }) => {
  const server = await startRunServer("");
  try {
    const seen = watch(page);
    const api = await mockApi(page, {
      getSettings: () => ok(SETTINGS.saved), getProject: () => ok(project()), getPersonaSet: () => ok(personas({ status: "confirmed" })), getTaskSpec: () => ok(tasks({ status: "confirmed" })), listRuns: () => ok({ items: [] }),
      getEvidenceImage: () => ({ status: 200, png: samplePng(1280, 800) }),
    });
    // 進度與事件交給真正會斷線的伺服器；其他請求照常攔截。
    await page.route(/\/api\/v1\/runs\/run_stopped(\/events.*)?$/, (route) => route.continue({ url: route.request().url().replace(/^http:\/\/[^/]+\//, server.url) }));
    server.state.latest = 1;
    await page.goto("/projects/prj_demo/run/run_stopped");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("測試進行中");
    await expect.poll(() => server.openStreams()).toBe(1);
    server.advance(3); // 目前項目由第 2 筆事件帶來；範例的 GET 內容不隨序號改變
    await expect(page.getByRole("img", { name: "操作 1 之後的測試畫面" })).toBeVisible();

    server.state.mode = "error";
    server.drop();
    await expect(page.getByRole("main")).toContainText("進度暫時無法更新");
    await expect(page.getByRole("button", { name: "停止測試" })).toBeDisabled();
    server.state.mode = "ok";
    await expect(page.getByRole("button", { name: "停止測試" })).toBeEnabled({ timeout: 15_000 });
    server.advance(5);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("正在停止");

    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    server.advance(8);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("測試已停止");
    await expect(page.getByRole("main")).toContainText("已結束 4・中斷 1・未執行 13");
    await page.getByRole("link", { name: "專案總覽" }).click();
    await expect.poll(() => server.openStreams()).toBe(0);
    expect(api.problems).toEqual([]);
    expect(seen).toMatchObject({ problems: [], external: [] });
  } finally { await server.close(); }
});
