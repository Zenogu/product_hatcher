// 整體驗收（AC-11）：計畫外的路徑、套用到一半失敗、取消，都不碰原始資料夾，也不留下看似完成的版本。
import { chmodSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { OpenPreviewPage } from "../../../src/server/revision/index.ts";
import { contents, editsAnswer, FIX, full, planAnswer, planItem, PROJECT, SITE, start, writeSite, type Edit, type Started } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPreviewPage>());
vi.mock("../../../src/server/revision/wiring.ts", async (original) => ({ ...await original<object>(), openPreviewPage: open, previewPorts: { before: 0, after: 0 } }));

const BOTH = [planItem({ files: ["app.js", "style.css"] })], COLOR: Edit = { path: "style.css", oldText: "#999", newText: "#111" };
async function notDelivered(s: Started, revision: any) {
  expect(revision.status).toBe("failed");
  expect(revision.error.message).not.toBe("");
  for (const [method, path] of [["GET", "export.zip"], ["GET", "test-check"], ["POST", "preview"]] as const) expect((await s.call(method, `/revisions/${revision.revisionId}/${path}`)).code).toBe("revision_not_ready");
}

/** 都指向 app.js 或資料夾外，但寫法和清單不同。 */
const STRANGE = (site: string) => [
  "../library-site/app.js", "..\\library-site\\app.js", "events/../app.js", "./app.js", "/app.js", "\\app.js", join(site, "app.js"), join(site, "app.js").replaceAll("\\", "/"), `\\\\?\\${join(site, "app.js")}`, "file:///app.js",
  "App.js", "APP.JS", "app.js.", "app.js ", "app.js::$DATA", "app.js\u0000", "NUL", "con.js", "events\\1.html", "%2e%2e/app.js",
];
test("修改內容用不同寫法指定路徑：全部拒絕，副本與原始檔都沒有改變", async () => {
  let bad = "";
  const s = await start(open, [planAnswer(), (response, seen) => editsAnswer(FIX, { path: bad, oldText: "goConfirm()", newText: "x()" })(response, seen)]), original = contents(s.site), { planId } = await s.confirmed();
  for (bad of STRANGE(s.site)) {
    const revision = await s.revise(planId);
    expect(["outside_confirmed_scope", "model_unavailable"], bad).toContain(revision.error?.code);
    await notDelivered(s, revision);
    expect(contents(s.copy(revision.revisionId)), bad).toEqual(original);
  }
  expect(contents(s.site)).toEqual(original);
  expect(contents(s.dir)).not.toHaveProperty("app.js");
  expect(open).not.toHaveBeenCalled();
}, 60_000);

test("計畫列出不存在或寫法不同的路徑：不產生計畫", async () => {
  let bad = "";
  const s = await start(open, [(response, seen) => planAnswer([planItem({ files: ["app.js", bad] })])(response, seen)]), original = contents(s.site), source = await s.register();
  for (bad of STRANGE(s.site)) expect((await s.plan({ kind: "source", sourceId: source.body.sourceId })).code, bad).toBe("model_output_invalid");
  expect((await s.call("GET", `/projects/${PROJECT}/changes`)).body.items).toEqual([]);
  expect(contents(s.site)).toEqual(original);
}, 60_000);

test("請求裡多帶檔案或路徑：不接受", async () => {
  const s = await start(open), { planId } = await s.confirmed(), { body } = await s.call("GET", `/change-plans/${planId}`);
  const extra = await s.call("PUT", `/change-plans/${planId}`, { baseVersion: 1, includedPlanItemIds: [body.changePlan.items[0].planItemId], files: ["hours.html"] });
  expect(extra.code).toBe("validation_failed");
  expect((await s.call("GET", `/change-plans/${planId}`)).body).toEqual(body);
});

test.each([["第二處找不到", [FIX, { ...COLOR, oldText: "沒有這段" }]], ["第一處找不到", [{ ...FIX, oldText: "沒有這段" }, COLOR]]])("兩個檔案的修改，%s：兩個都不套用；同一份計畫可以再試", async (_, edits) => {
  const s = await start(open, [planAnswer(BOTH), editsAnswer(...edits), editsAnswer(FIX, COLOR)]), original = contents(s.site), { planId } = await s.confirmed(), failed = await s.revise(planId);
  await notDelivered(s, failed);
  expect(failed).toMatchObject({ error: { code: "check_failed", message: expect.stringContaining("找不到要修改的那段內容") }, files: [] });
  expect(contents(s.copy(failed.revisionId))).toEqual(original);
  const again = await s.revise(planId);
  expect(again).toMatchObject({ status: "ready", revisionNumber: 2 });
  expect(again.files.map((f: any) => f.path)).toEqual(["app.js", "style.css"]);
  expect(contents(s.site)).toEqual(original);
});

test("寫到第二個檔案時磁碟拒絕寫入：標為失敗、說明原因，不會被當成完成；恢復後可以重試", async () => {
  let locked = "";
  const lock = (response: any, seen: any) => {
    // 副本已經複製好，Claude 還沒回覆；這時讓第二個檔案不能寫入。
    const root = join(s.data, "revisions"), [id] = readdirSync(root);
    chmodSync(locked = join(root, id!, "copy", "style.css"), 0o444);
    editsAnswer(FIX, COLOR)(response, seen);
  };
  const s: Started = await start(open, [planAnswer(BOTH), lock, editsAnswer(FIX, COLOR)]), original = contents(s.site), { planId } = await s.confirmed(), failed = await s.revise(planId);
  chmodSync(locked, 0o666);
  await notDelivered(s, failed);
  expect(failed).toMatchObject({ error: { code: "storage_failed", message: expect.stringContaining("磁碟空間與權限") }, copyManifestSha256: null, checks: [] });
  expect(readFileSync(join(s.copy(failed.revisionId), "app.js"), "utf8")).toContain("'click'"); // 真的停在一半
  expect(open).not.toHaveBeenCalled();
  await s.restart();
  expect((await s.call("GET", `/revisions/${failed.revisionId}`)).body).toEqual(failed);
  expect((await s.plan({ kind: "revision", revisionId: failed.revisionId }, "再改")).code).toBe("revision_not_ready");
  expect(await s.revise(planId)).toMatchObject({ status: "ready", revisionNumber: 2 });
  expect(contents(s.site)).toEqual(original);
});

test("來源裡有指向自己的捷徑：副本是真的檔案，改了也不會經過捷徑寫回原始檔", async () => {
  const s = await start(open, [planAnswer([planItem({ files: ["again/1.html"] })]), editsAnswer({ path: "again/1.html", oldText: "預約", newText: "立即預約" })]);
  symlinkSync(join(s.site, "events"), join(s.site, "again"), "junction");
  const before = readFileSync(join(s.site, "events/1.html"), "utf8"), { planId } = await s.confirmed(), revision = await s.revise(planId);
  expect(revision).toMatchObject({ status: "ready", files: [{ path: "again/1.html" }] });
  const copy = s.copy(revision.revisionId);
  expect(readdirSync(copy, { withFileTypes: true }).filter((f) => f.isSymbolicLink())).toEqual([]);
  expect(readFileSync(join(copy, "again/1.html"), "utf8")).toContain("立即預約");
  expect([readFileSync(join(copy, "events/1.html"), "utf8"), readFileSync(join(s.site, "events/1.html"), "utf8")]).toEqual([before, before]);
});

test("正在產生計畫時關閉產品（取消）：沒有計畫、沒有修改版，原始檔不變", async () => {
  const s = await start(open, [() => {}]), original = contents(s.site), source = await s.register(), asking = s.plan({ kind: "source", sourceId: source.body.sourceId });
  asking.catch(() => {});
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(1));
  await s.restart();
  expect((await s.call("GET", `/projects/${PROJECT}/changes`)).body.items).toEqual([]);
  expect(contents(s.site)).toEqual(original);
});

test("連續修改三版：每一版只改自己的副本，先前各版與原始檔一個位元組都沒變", async () => {
  const s = await start(open, [
    planAnswer(), editsAnswer(FIX), planAnswer([planItem({ files: ["style.css"] })]), editsAnswer(COLOR), planAnswer([planItem({ files: ["hours.html"] })]), editsAnswer({ path: "hours.html", oldText: "九點", newText: "上午九點" }),
  ]), original = contents(s.site), kept: [string, object][] = [[s.site, original]];
  let last = await s.revise((await s.confirmed()).planId);
  for (const adjustment of ["顏色深一點", "時間寫清楚"]) {
    kept.push([s.copy(last.revisionId), contents(s.copy(last.revisionId))]);
    const { planId } = (await s.plan({ kind: "revision", revisionId: last.revisionId }, adjustment)).body.changePlan;
    await s.confirm(planId);
    const next = await s.revise(planId);
    expect(next).toMatchObject({ status: "ready", baseRevisionId: last.revisionId, revisionNumber: last.revisionNumber + 1 });
    last = next;
  }
  for (const [dir, before] of kept) expect(contents(dir)).toEqual(before);
  const changed = Object.entries(contents(s.copy(last.revisionId))).filter(([path, data]) => data !== (original as Record<string, string>)[path]).map(([path]) => path);
  expect(changed).toEqual(["app.js", "hours.html", "style.css"]);
  expect((await s.call("GET", `/projects/${PROJECT}/changes?runId=${full.run.runId}`)).body.items).toHaveLength(3);
});

test("入口頁的大小寫和真正的檔名不同：不接受，不靠 Windows 猜成同一個", async () => {
  const s = await start(open);
  writeSite(s.site, { "Readme.HTML": SITE["hours.html"]! });
  const { body } = await s.register();
  expect(body.manifest.map((f: any) => f.path)).toContain("Readme.HTML");
  expect((await s.register(s.site, "readme.html")).code).toBe("validation_failed");
});
