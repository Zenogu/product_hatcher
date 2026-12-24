// 專案、網址檢查與截圖。瀏覽器是假的，不連任何網站。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import type { OpenPage } from "../../../src/server/prep/index.ts";
import { page, PNG, SITE, start } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPage>());
vi.mock("../../../src/server/prep/open-page.ts", () => ({ openPage: open }));
beforeEach(() => { vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-FAKE-PREP-TEST"); });

test("建立、改名、列出，重啟後仍在", async () => {
  const s = await start(open), id = await s.project({ name: " 圖書館 " });
  expect((await s.call("GET", `/projects/${id}`)).body).toMatchObject({ name: "圖書館", version: 1, accessCheck: null });
  expect((await s.call("PUT", `/projects/${id}/name`, { name: null })).body).toMatchObject({ name: null, version: 1 });
  const other = await s.project();
  await s.restart();
  expect((await s.call("GET", "/projects")).body.items.map((p: any) => p.projectId).sort()).toEqual([id, other].sort());
});

test("不合格的網址與找不到的專案", async () => {
  const s = await start(open);
  for (const url of ["ftp://x.example", "https://user:pw@x.example/", "http://127.0.0.1:4310/", "http://localhost:4312/a", "not a url"])
    expect(await s.call("POST", "/projects", { url, summary: "x" }), url).toMatchObject({ status: 400, code: "validation_failed" });
  expect((await s.call("GET", "/projects")).body.items).toEqual([]);
  for (const [method, path, body] of [["GET", ""], ["POST", "/access-check"], ["GET", "/persona-set"], ["GET", "/task-spec"], ["PUT", "/name", { name: "x" }], ["POST", "/persona-set/generate", { baseVersion: null }]] as const)
    expect(await s.call(method, `/projects/prj_none${path}`, body), path).toMatchObject({ status: 404, code: "not_found" });
});

test("修改：版本加一；內容沒變不加；舊版本與不存在的帳號被拒絕", async () => {
  const s = await start(open), id = await s.project(), path = `/projects/${id}`;
  await s.call("POST", `${path}/access-check`);
  expect((await s.call("PATCH", path, { baseVersion: 1, summary: "社區圖書館" })).body.version).toBe(1);
  expect((await s.call("PATCH", path, { baseVersion: 1, summary: "新簡介" })).body).toMatchObject({ version: 2, accessCheck: { status: "reachable" } });
  expect(await s.call("PATCH", path, { baseVersion: 1, summary: "過期" })).toMatchObject({ status: 409, code: "version_conflict" });
  expect((await s.call("PATCH", path, { baseVersion: 2, url: "https://new.example/" })).body).toMatchObject({ version: 3, accessCheck: null });
  expect(await s.call("GET", `${path}/access-check/screenshot`)).toMatchObject({ code: "not_found" });
  const conditions = [{ kind: "login", description: "一般讀者", credentialRef: "cred_none" }];
  expect((await s.call("PATCH", path, { baseVersion: 3, accessConditions: conditions })).body.error.details[0].path).toBe("/accessConditions/0/credentialRef");
});

test("同時修改只有一個成功", async () => {
  const s = await start(open), id = await s.project();
  const got = await Promise.all(["甲", "乙", "丙"].map((summary) => s.call("PATCH", `/projects/${id}`, { baseVersion: 1, summary })));
  expect(got.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  expect((await s.call("GET", `/projects/${id}`)).body.version).toBe(2);
});

test.each(["unreachable", "login_required", "access_denied", "human_verification_required"] as const)("網站 %s 仍回 200，結果寫在 accessCheck", async (status) => {
  const s = await start(open), id = await s.project();
  open.mockResolvedValue(page(status, { observation: null, screenshot: null }));
  expect(await s.call("POST", `/projects/${id}/access-check`)).toMatchObject({ status: 200, body: { version: 1, accessCheck: { status, screenshotPath: null } } });
  expect(await s.call("GET", `/projects/${id}/access-check/screenshot`)).toMatchObject({ status: 404 });
});

test("截圖可以取回；重複檢查沿用同一次；傳入取消訊號與本工具的埠", async () => {
  const s = await start(open), id = await s.project();
  let finish!: () => void;
  open.mockImplementation(() => new Promise((resolve) => { finish = () => resolve(page()); }));
  const both = Promise.all([1, 2].map(() => s.call("POST", `/projects/${id}/access-check`)));
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  await s.call("PUT", `/projects/${id}/name`, { name: "檢查中改名" }); // 檢查期間仍可使用
  finish();
  expect((await both).map((r) => r.body.accessCheck.status)).toEqual(["reachable", "reachable"]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(SITE, { signal: expect.any(AbortSignal), blockedPorts: [s.config.port] });
  expect((await s.call("GET", `/projects/${id}`)).body.name).toBe("檢查中改名");
  expect((await s.call("GET", `/projects/${id}/access-check/screenshot`)).body).toEqual(PNG);
});

test("檢查期間改了網址，就改查新網址", async () => {
  const s = await start(open), id = await s.project();
  let finish!: () => void;
  open.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(page("unreachable")); }));
  const checking = s.call("POST", `/projects/${id}/access-check`);
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  await s.call("PATCH", `/projects/${id}`, { baseVersion: 1, url: "https://new.example/" });
  finish();
  expect((await checking).body).toMatchObject({ url: "https://new.example/", accessCheck: { status: "reachable" } });
  expect(open.mock.lastCall![0]).toBe("https://new.example/");
});

test("瀏覽器故障回錯誤，不寫成網站的結果；損壞的專案不影響清單，日誌不含內容", async () => {
  const s = await start(open), id = await s.project({ summary: "秘密簡介" }), broken = await s.project();
  open.mockRejectedValue(new Error("browser crashed at 秘密簡介"));
  expect(await s.call("POST", `/projects/${id}/access-check`)).toMatchObject({ status: 500, code: "internal_error" });
  expect((await s.call("GET", `/projects/${id}`)).body.accessCheck).toBeNull();
  const file = join(s.config.dataDir, "projects", broken, "project.json");
  expect(existsSync(file)).toBe(true);
  writeFileSync(file, readFileSync(file, "utf8").slice(0, 20));
  expect((await s.call("GET", "/projects")).body.items.map((p: any) => p.projectId)).toEqual([id]);
  expect(s.log()).toContain("project unreadable");
  expect(s.log()).not.toContain("秘密簡介");
});
