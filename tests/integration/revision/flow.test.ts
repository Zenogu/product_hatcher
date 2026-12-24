// 從登錄來源到匯出，以及再次修改。
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { expect, test, vi } from "vitest";
import type { OpenPreviewPage } from "../../../src/server/revision/index.ts";
import { reply } from "../server/helpers.ts";
import { answer, contents, editsAnswer, FIX, full, ISSUES, planAnswer, planItem, PROJECT, REVISED, revised, RUN, SITE, start } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPreviewPage>());
vi.mock("../../../src/server/revision/wiring.ts", async (original) => ({ ...await original<object>(), openPreviewPage: open, previewPorts: { before: 0, after: 0 } }));

const text = (seen: any) => seen.body.messages[0].content[0].text as string;

test("確認後才修改副本；原始檔不變；五項檢查與前後截圖齊全；停在這裡不再呼叫 Claude", async () => {
  const s = await start(open), original = contents(s.site);
  const { source, planId } = await s.confirmed();
  expect(source).toMatchObject({ displayName: "library-site", entryHtml: "index.html", support: { status: "supported", reasons: [] } });
  expect(s.claude.requests).toHaveLength(1);
  const revision = await s.revise(planId);
  expect(revision).toMatchObject({ status: "ready", error: null, revisionNumber: 1, omittedPages: [] });
  expect(await s.violations(revision)).toEqual([]);
  expect(revision.checks.map((c: any) => [c.name, c.status])).toEqual(["syntax", "resources", "launch", "original_unchanged", "within_scope"].map((name) => [name, "passed"]));
  expect(revision.files).toHaveLength(1);
  expect(revision.files[0].unifiedDiff).toContain("-document.querySelector('#book').addEventListener('clik', goConfirm);\n+document.querySelector('#book').addEventListener('click', goConfirm);\n");
  expect(revision.pageComparisons.map((p: any) => [p.pagePath, p.role, p.visualChange])).toEqual([["index.html", "entry", "same"], ["events/1.html", "affected", "same"]]);
  expect(contents(s.site)).toEqual(original);
  const { "app.js": changed, ...rest } = contents(s.copy(revision.revisionId)), { "app.js": _, ...others } = original;
  expect(rest).toEqual(others);
  expect(Buffer.from(changed!, "base64").toString()).toBe(SITE["app.js"]!.replace("clik", "click"));

  // 計畫請求帶全部可編輯檔案；修改請求只帶已選項目的檔案。
  expect(text(s.claude.requests[0])).toContain("hours.html");
  expect(text(s.claude.requests[1])).toContain("goConfirm");
  for (const other of ["hours.html", "style.css", "圖書館"]) expect(text(s.claude.requests[1])).not.toContain(other);

  // 重新整理、重新啟動、閒置都不會自己開始任何事。
  for (const path of [`/revisions/${revision.revisionId}`, `/change-plans/${planId}`, `/projects/${PROJECT}/changes`]) expect((await s.call("GET", path)).status).toBe(200);
  await s.restart();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect((await s.call("GET", `/revisions/${revision.revisionId}`)).body).toEqual(revision);
  expect(s.claude.requests).toHaveLength(2);
  expect((await s.call("GET", `/projects/${PROJECT}/changes`)).body.items[0].revisions).toHaveLength(1);
  expect(s.log()).not.toContain(JSON.stringify(s.site).slice(1, -1));
});

test("截圖、測試前檢查、匯出與修改紀錄", async () => {
  const s = await start(open, [planAnswer([planItem({ files: ["style.css"] })]), editsAnswer({ path: "style.css", oldText: "}\nbutton { color: #999", newText: "}\nbutton { color: #111" })]);
  const { planId } = await s.confirmed(), revision = await s.revise(planId), id = revision.revisionId;
  expect(revision.status).toBe("ready");
  expect(readFileSync(join(s.copy(id), "style.css"), "utf8")).toBe("body { margin: 0 }\r\nbutton { color: #111 }\r\n");
  const [page] = revision.pageComparisons;
  expect(page.visualChange).toBe("changed");
  for (const side of ["before", "after"]) {
    const image = await s.call("GET", `/revisions/${id}/captures/${page.comparisonId}/${side}`);
    expect([image.status, image.headers["content-type"], image.body.length]).toEqual([200, "image/png", page[side].byteLength]);
  }
  for (const path of [`${page.comparisonId}/middle`, "cmp_none/before", "..%2f..%2fcopy/before"]) expect((await s.call("GET", `/revisions/${id}/captures/${path}`)).code).toBe("not_found");

  const check = await s.call("GET", `/revisions/${id}/test-check`);
  expect(check.body).toMatchObject({ revisionId: id, baseRunId: RUN, canStart: true });
  expect(check.body.tasks).toHaveLength(full.run.snapshot.taskSpecification.tasks.length);

  const zip = await s.call("GET", `/revisions/${id}/export.zip`), files = unzipSync(zip.body);
  expect(zip.headers["content-disposition"]).toBe('attachment; filename="revision-1.zip"');
  const images = ["comparison/1-index-after.png", "comparison/1-index-before.png", "comparison/2-events_1-after.png", "comparison/2-events_1-before.png"];
  expect(Object.keys(files).sort()).toEqual(["changes.diff", ...images, ...Object.keys(SITE).map((p) => `site/${p}`)].sort());
  expect(Buffer.from(files["site/style.css"]!).toString()).toContain("#111");
  expect(Buffer.from(files["changes.diff"]!).toString()).toBe(revision.files[0].unifiedDiff);

  s.put(`runs/${REVISED}/run.json`, { ...revised.run, snapshot: { ...revised.run.snapshot, target: { ...revised.run.snapshot.target, revisionId: id } } });
  const history = (path = "") => s.call("GET", `/projects/${PROJECT}/changes${path}`);
  expect((await history()).body.items).toMatchObject([{ planId, planVersion: 1, planStatus: "confirmed", runId: RUN, revisions: [{ revisionId: id, status: "ready", testRunIds: [REVISED] }] }]);
  expect((await history(`?runId=${RUN}`)).body.items).toHaveLength(1);
  expect((await history(`?runId=${REVISED}`)).body.items).toEqual([]);
  expect((await s.call("GET", "/projects/prj_none/changes")).code).toBe("not_found");

  // 副本被人從外面改過，就不能再當成品。
  writeFileSync(join(s.copy(id), "hours.html"), "被改過");
  for (const [method, path] of [["GET", "test-check"], ["POST", "preview"]] as const) expect((await s.call(method, `/revisions/${id}/${path}`)).code).toBe("revision_not_ready");
  expect((await s.call("GET", `/revisions/${id}/export.zip`)).code).toBe("export_failed");
});

test("再次修改：用新副本與新編號，原始檔和先前副本都不變；原始資料夾移走後仍可進行", async () => {
  const again = planItem({ issueIds: [ISSUES[0]], purpose: "按鈕更明顯", files: ["style.css"] });
  const s = await start(open, [
    planAnswer(), editsAnswer(FIX), planAnswer([again], ISSUES.slice(1).map((issueId) => ({ issueId, reason: "已處理" }))), editsAnswer({ path: "style.css", oldText: "#999", newText: "#111" }),
  ]);
  const { source, planId } = await s.confirmed(), first = await s.revise(planId), base = { kind: "revision", revisionId: first.revisionId };
  expect((await s.plan(base)).code).toBe("validation_failed");
  const copy = contents(s.copy(first.revisionId));
  renameSync(s.site, `${s.site}-moved`);
  expect((await s.plan({ kind: "source", sourceId: source.sourceId })).code).toBe("source_changed");

  const second = await s.plan(base, "希望按鈕更明顯");
  expect(second.body.changePlan).toMatchObject({ baseRevisionId: first.revisionId, baseManifestSha256: first.copyManifestSha256, adjustment: "希望按鈕更明顯", status: "draft" });
  const request = text(s.claude.requests.at(-1));
  for (const part of ["'click'", "以修改版第 1 版為基礎", '"purpose":"讓預約按鈕有反應"', "希望按鈕更明顯"]) expect(request).toContain(part);
  await s.confirm(second.body.changePlan.planId);
  const revision = await s.revise(second.body.changePlan.planId);
  expect(revision).toMatchObject({ status: "ready", revisionNumber: 2, baseRevisionId: first.revisionId, originalManifestSha256Before: null, originalManifestSha256After: null });
  expect(revision.checks.find((c: any) => c.name === "original_unchanged").message).toContain("原始資料夾已不在原位，這次沒有讀寫它");
  const manifest = source.manifest.map((f: any) => (f.path === "app.js" ? { path: f.path, sha256: first.files[0].afterSha256, byteLength: first.files[0].afterByteLength } : f));
  expect(await s.violations(revision, { revision: first, manifest })).toEqual([]);
  expect(contents(s.copy(first.revisionId))).toEqual(copy);
  expect(contents(`${s.site}-moved`)["style.css"]).toBe(copy["style.css"]);
  expect((await s.call("GET", `/projects/${PROJECT}/changes`)).body.items.map((p: any) => p.revisions[0].revisionNumber)).toEqual([2, 1]);
});

test("勾選與確認：版本與內容要相同；已確認後改勾選會變成下一版草稿；報告重新分析後失效", async () => {
  const items = [planItem(), planItem({ purpose: "樣式", files: ["style.css"] })];
  const s = await start(open, [planAnswer(items), editsAnswer(FIX)]), source = await s.register();
  const { changePlan, contentSha256 } = (await s.plan({ kind: "source", sourceId: source.body.sourceId })).body, path = `/change-plans/${changePlan.planId}`;
  const [one, two] = changePlan.items.map((i: any) => i.planItemId);
  expect((await s.call("POST", `${path}/revisions`)).code).toBe("plan_not_confirmed");
  const saved = await s.call("PUT", path, { baseVersion: 1, includedPlanItemIds: [one] });
  expect(saved.body.changePlan).toMatchObject({ version: 1, status: "draft", items: [{ included: true }, { included: false }] });
  expect((await s.call("POST", `${path}/confirm`, { version: 1, contentSha256 })).code).toBe("version_conflict");
  expect((await s.call("PUT", path, { baseVersion: 1, includedPlanItemIds: ["pit_none"] })).code).toBe("validation_failed");
  const confirmed = await s.confirm(changePlan.planId);
  expect(confirmed.body.changePlan.status).toBe("confirmed");
  expect((await s.confirm(changePlan.planId)).body).toEqual(confirmed.body);
  expect((await s.revise(changePlan.planId)).status).toBe("ready");
  expect(text(s.claude.requests[1])).not.toContain("樣式");

  expect((await s.call("PUT", path, { baseVersion: 1, includedPlanItemIds: [one, two] })).body.changePlan).toMatchObject({ version: 2, status: "draft", confirmation: null });
  expect((await s.call("PUT", path, { baseVersion: 1, includedPlanItemIds: [two] })).code).toBe("version_conflict");
  expect((await s.call("POST", `${path}/revisions`)).code).toBe("plan_not_confirmed");
  await s.confirm(changePlan.planId);
  s.put(`runs/${RUN}/analysis.json`, { ...full.analysis, issues: full.analysis.issues.slice(1) });
  expect((await s.call("POST", `${path}/revisions`)).code).toBe("plan_stale");
  expect((await s.call("GET", path)).body.changePlan.status).toBe("stale");
  expect((await s.confirm(changePlan.planId)).code).toBe("plan_stale");
});

test("計畫回覆不合格就重問，最多三次；問題必須各有去向，檔案必須存在", async () => {
  const bad = [planAnswer([planItem({ files: ["none.js"] })]), planAnswer([planItem({ issueIds: ["iss_none"] })]), planAnswer([planItem()], [{ issueId: ISSUES[0], reason: "重複" }]), planAnswer([]), answer({ items: "x" })];
  const rejected = reply(401, { type: "error", error: { type: "authentication_error", message: "x" } });
  const s = await start(open, [...bad.slice(0, 2), planAnswer(), ...bad.slice(2), rejected]), source = await s.register(), base = { kind: "source", sourceId: source.body.sourceId };
  expect((await s.plan(base)).status).toBe(201);
  expect((await s.plan(base)).code).toBe("model_output_invalid");
  expect(s.claude.requests).toHaveLength(6);
  expect((await s.plan(base)).code).toBe("api_key_rejected");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  expect((await s.plan(base)).code).toBe("api_key_missing");
  expect((await s.call("GET", `/projects/${PROJECT}/changes`)).body.items).toHaveLength(1);
});

test("同時送出相同的計畫請求只問一次；沒有可修改的項目不能確認", async () => {
  const s = await start(open, [planAnswer([], ISSUES.map((issueId) => ({ issueId, reason: "找不到對應檔案" })))]), source = await s.register(), base = { kind: "source", sourceId: source.body.sourceId };
  const [a, b] = await Promise.all([s.plan(base), s.plan(base)]);
  expect(a.body).toEqual(b.body);
  expect(s.claude.requests).toHaveLength(1);
  expect((await s.confirm(a.body.changePlan.planId)).code).toBe("validation_failed");
});
