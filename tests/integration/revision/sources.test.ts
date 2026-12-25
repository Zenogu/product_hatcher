// 來源登錄：只讀、只看資料夾內、惡意檔名與連結；以及預覽伺服器的界線。
import { linkSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { join, toNamespacedPath } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import type { OpenPreviewPage } from "../../../src/server/revision/index.ts";
import { createPreview } from "../../../src/server/revision/preview.ts";
import { copyTree, isInside, isSafePath, overwrite, readVerified, scan } from "../../../src/server/revision/scan.ts";
import { tempDir } from "../server/helpers.ts";
import { contents, full, readPage, SITE, start, writeSite } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPreviewPage>());
vi.mock("../../../src/server/revision/wiring.ts", async (original) => ({ ...await original<object>(), openPreviewPage: open, previewPorts: { before: 0, after: 0 } }));

test("登錄只讀：略過 .git 與 node_modules，路徑排序，絕對路徑不出現在回應", async () => {
  const s = await start(open);
  writeSite(s.site, { ".git/config": "x", "Node_Modules/a/index.html": "x", "sub/.git/x": "x", "活動 頁.html": "<p>x</p>" });
  const before = contents(s.site), { body, status } = await s.register();
  expect(status).toBe(201);
  expect(body.manifest.map((f: any) => f.path)).toEqual([...Object.keys(SITE), "活動 頁.html"].sort());
  expect(JSON.stringify(body)).not.toContain("uxt-server-");
  expect((await s.call("GET", `/sources/${body.sourceId}`)).body).toEqual(body);
  expect(contents(s.site)).toEqual(before);
  for (const id of ["src_none", "..%2fx", "src_a%2f..%2fb"]) expect((await s.call("GET", `/sources/${id}`)).code).toBe("not_found");
});

test("入口頁：多個候選時列出；指定的必須存在；單一 HTML 檔只看那一個", async () => {
  const s = await start(open);
  writeSite(s.site, { "mobile/index.html": "<p>x</p>" });
  const asked = await s.register();
  expect([asked.code, asked.body.error.entryCandidates]).toEqual(["entry_html_required", ["index.html", "mobile/index.html"]]);
  expect((await s.register(s.site, "mobile/index.html")).body.entryHtml).toBe("mobile/index.html");
  for (const entry of ["Index.html", "none.html", "app.js"]) expect((await s.register(s.site, entry)).code).toBe("validation_failed");
  const single = await s.register(join(s.site, "hours.html"));
  expect(single.body).toMatchObject({ displayName: "hours.html", entryHtml: "hours.html", manifest: [{ path: "hours.html" }] });
});

test("不接受的路徑：相對、網路、裝置、不存在、本工具的資料夾；測試還沒結束也不行", async () => {
  const s = await start(open);
  writeSite(join(s.data, "inside"), { "index.html": "x" });
  const bad = [
    "library-site", "\\\\server\\share", "//server/share", `\\\\?\\${s.site}`, "\\\\.\\C:", join(s.dir, "none"), join(s.site, "app.js"),
    s.data, s.dir, join(s.data, "inside"), join(s.data, "inside", "index.html"), s.data.toUpperCase(),
  ];
  for (const path of bad) expect((await s.register(path)).code, path).toBe("validation_failed");
  s.put("runs/run_going/run.json", { ...full.run, runId: "run_going", status: "running", stopReason: null, endedAt: null, analysisStatus: "not_started" });
  expect((await s.register(s.site, null, "run_going")).code).toBe("run_not_finished");
  expect((await s.register(s.site, null, "run_none")).code).toBe("not_found");
});

test("不支援的來源照實列出原因，而且不能建立計畫", async () => {
  const s = await start(open), site = (name: string, files: Record<string, string>) => writeSite(join(s.dir, name), files);
  const reasons = async (path: string) => {
    const { body } = await s.register(path);
    expect(body.support.status).toBe("unsupported");
    expect((await s.plan({ kind: "source", sourceId: body.sourceId })).code).toBe("source_unsupported");
    return body.support.reasons;
  };
  expect(await reasons(site("vue", { "index.html": "<div id=app></div>", "src/App.vue": "x", "b/index.html": "x" }))).toEqual(["framework_source"]);
  expect(await reasons(site("bundle", { "index.html": '<div id="root"></div><script src="/assets/index-Ab3dE6gH.js"></script>', "assets/index-Ab3dE6gH.js": "x" }))).toEqual(["bundled_output"]);
  expect(await reasons(site("empty", { "a.txt": "x" }))).toEqual(["no_entry_html"]);
  const many = site("many", { "index.html": "x" });
  for (let i = 0; i < 2000; i++) writeFileSync(join(many, `${i}.txt`), "");
  expect(await reasons(many)).toEqual(["too_large"]);
  expect(s.claude.requests).toHaveLength(0);
}, 30_000);

test("連結與 junction：指向外面就拒絕，指向裡面照常讀，繞圈不會卡住", async () => {
  const dir = tempDir(), outside = writeSite(join(dir, "outside"), { "secret.html": "祕密" }), site = writeSite(join(dir, "site")), root = { dir: site, only: null };
  symlinkSync(join(site, "events"), join(site, "again"), "junction");
  symlinkSync(site, join(site, "events", "loop"), "junction");
  const inside = await scan(root);
  expect(inside.status === "ok" && inside.manifest.map((f) => f.path)).toEqual([...Object.keys(SITE), "again/1.html"].sort());
  symlinkSync(outside, join(site, "link"), "junction");
  expect(await scan(root)).toMatchObject({ status: "refused", reasons: ["link_outside_root"] });
  rmSync(join(site, "link"));
  symlinkSync(join(dir, "gone"), join(site, "broken"), "junction");
  expect(await scan(root)).toMatchObject({ reasons: ["unreadable"] });
  // 名稱開頭相同的旁邊資料夾不算在裡面
  expect([isInside(site, `${site}-2`), isInside(site, join(site, "..x")), isInside(site, site.toUpperCase()), isInside(site, "D:\\x")]).toEqual([false, true, true, false]);
  // 登錄後，整個資料夾被換成指向別處的 junction
  renameSync(site, join(dir, "old"));
  symlinkSync(outside, site, "junction");
  expect(await scan(root)).toMatchObject({ status: "refused", reasons: ["link_outside_root"] });
  await expect(readVerified(root, { path: "../outside/secret.html", sha256: "0".repeat(64), byteLength: 1 })).rejects.toThrow("已改變");
});

test("惡意或 Windows 特殊檔名不進清單", async () => {
  for (const name of ["con.html", "a/NUL", "com1.js", "a./b.js", "a /b.js", "x.js.", "a\\b", "a:b", "../a", "/a", "a//b", "a\u0000", "\ud800.js"]) expect(isSafePath(name), JSON.stringify(name)).toBe(false);
  for (const name of ["console.js", "a/.htaccess", "中文 (1).html", "-x.js", "a'b&c.css", "%2e%2e.html"]) expect(isSafePath(name), name).toBe(true);
  const site = writeSite(join(tempDir(), "site")), strange = `${toNamespacedPath(join(site, "app.js"))}.`;
  writeFileSync(strange, "結尾有點的檔名");
  onTestFinished(() => rmSync(strange, { force: true }));
  expect(await scan({ dir: site, only: null })).toMatchObject({ status: "refused", reasons: ["unreadable"] });
});

test("副本只寫入新建立的資料夾；寫入前再確認真實位置；硬連結不會寫回原始檔", async () => {
  const dir = tempDir(), site = writeSite(join(dir, "site")), root = { dir: site, only: null }, copy = join(dir, "copy");
  linkSync(join(site, "app.js"), join(site, "linked.js"));
  const state = await scan(root), before = contents(site);
  if (state.status !== "ok") throw new Error("應該可以讀");
  await copyTree(root, state.manifest, copy);
  expect(contents(copy)).toEqual(before);
  await overwrite(copy, "app.js", Buffer.from("x"));
  expect(contents(site)).toEqual(before);
  expect(contents(copy)["app.js"]).toBe(Buffer.from("x").toString("base64"));
  await expect(copyTree(root, state.manifest, copy)).rejects.toThrow("EEXIST");
  rmSync(join(copy, "events"), { recursive: true });
  symlinkSync(join(site, "events"), join(copy, "events"), "junction");
  for (const path of ["events/1.html", "../site/app.js"]) await expect(overwrite(copy, path, Buffer.from("x"))).rejects.toThrow("離開副本");
  expect(contents(site)).toEqual(before);
});

/** fetch 會先整理網址，所以直接送出原始路徑。 */
const raw = (origin: string, path: string, options: { method?: string; headers?: Record<string, string> } = {}) =>
  new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const { hostname, port } = new URL(origin);
    httpRequest({ hostname, port, path, agent: false, ...options }, async (response) => {
      let body = "";
      response.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
      for await (const chunk of response) body += chunk;
      resolve({ status: response.statusCode!, headers: response.headers, body });
    }).on("error", reject).end();
  });

test("預覽伺服器：只讀、只回清單內且內容相同的檔案", async () => {
  const dir = tempDir(), site = writeSite(join(dir, "site"), { ...SITE, "docs/index.html": "docs page", "中 文.html": "Chinese name" }), root = { dir: site, only: null }, state = await scan(root);
  if (state.status !== "ok") throw new Error("應該可以讀");
  writeSite(dir, { "secret.txt": "祕密" });
  writeSite(site, { "later.html": "登錄後才新增" });
  const preview = createPreview({ before: 0, after: 0 });
  onTestFinished(() => preview.close());
  await preview.start();
  const get = (path: string, options = {}) => raw(preview.origin("after"), path, options);
  expect((await get("/index.html")).status).toBe(404); // 還沒有指定版本
  preview.mount("after", { root, manifest: state.manifest });
  expect(await get("/")).toMatchObject({ status: 200, body: SITE["index.html"], headers: { "content-type": "text/html", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  expect((await get("/%E4%B8%AD%20%E6%96%87.html?a=1")).body).toBe("Chinese name");
  expect(await get("/docs?a=1")).toMatchObject({ status: 307, headers: { location: "/docs/?a=1" } });
  expect((await get("/docs/")).body).toBe("docs page");
  expect(await get("/index.html", { method: "HEAD" })).toMatchObject({ status: 200, body: "" });
  const outside = ["/../secret.txt", "/..%2fsecret.txt", "/..%5csecret.txt", "/%2e%2e/secret.txt", "/later.html", "/INDEX.html", "/index.html::$DATA", "/index.html.", "/C:/Windows/win.ini", "//secret.txt", "/%", "/events"];
  for (const path of outside) expect((await get(path)).status, path).toBe(404);
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) expect((await get("/index.html", { method })).status).toBe(405);
  expect((await get("/index.html", { headers: { host: "evil.example" } })).status).toBe(403);
  expect((await get("/app.js", { headers: { "service-worker": "script" } })).status).toBe(403);
  writeFileSync(join(site, "hours.html"), "改過");
  expect((await get("/hours.html")).status).toBe(409);
  expect((await raw(preview.origin("before"), "/index.html")).status).toBe(404);
});

test("開啟預覽：前後各自正確；原始檔改變後不顯示錯的版本；關閉產品後預覽也停止", async () => {
  const s = await start(open), origins: string[] = [];
  open.mockImplementation(async (url, options) => { origins.push(new URL(url).origin); return readPage(url, options); });
  const { planId } = await s.confirmed(), { revisionId } = await s.revise(planId), before = origins[0]!, after = origins[1]!;
  const opened = await s.call("POST", `/revisions/${revisionId}/preview`);
  expect(opened.body).toEqual({ beforeUrl: "http://127.0.0.1:4311/index.html", afterUrl: "http://127.0.0.1:4312/index.html" });
  expect([(await raw(before, "/app.js")).body, (await raw(after, "/app.js")).body]).toEqual([SITE["app.js"], SITE["app.js"]!.replace("clik", "click")]);
  mkdirSync(join(s.site, "x")); // 空資料夾不影響
  expect((await s.call("POST", `/revisions/${revisionId}/preview`)).body.beforeUrl).not.toBeNull();
  writeFileSync(join(s.site, "app.js"), "// 使用者後來改的");
  expect((await s.call("POST", `/revisions/${revisionId}/preview`)).body.beforeUrl).toBeNull();
  expect([(await raw(before, "/app.js")).status, (await raw(after, "/app.js")).status]).toEqual([404, 200]);
  expect((await s.call("POST", "/revisions/rev_none/preview")).code).toBe("not_found");
  await s.close();
  await expect(raw(after, "/app.js")).rejects.toThrow();
});
