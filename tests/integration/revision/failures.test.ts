// 失敗、中斷、來源中途改變與磁碟錯誤：不交付只改一半的副本，原始檔永遠不變。
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import type { OpenPreviewPage } from "../../../src/server/revision/index.ts";
import { failure, message } from "../server/helpers.ts";
import { contents, editsAnswer, fakePng, FIX, full, planAnswer, planItem, readPage, REVISED, revised, start, type Edit, type Started } from "./helpers.ts";

const open = vi.hoisted(() => vi.fn<OpenPreviewPage>());
vi.mock("../../../src/server/revision/wiring.ts", async (original) => ({ ...await original<object>(), openPreviewPage: open, previewPorts: { before: 0, after: 0 } }));

const TWO = [planItem(), planItem({ purpose: "樣式", files: ["style.css"] })], ONE = TWO.slice(0, 1);
const revisionIds = (s: Started) => (existsSync(join(s.data, "revisions")) ? readdirSync(join(s.data, "revisions")) : []);
async function expectFailed(s: Started, code: string, revision: any) {
  expect(revision).toMatchObject({ status: "failed", error: { code }, pageComparisons: [] });
  expect(revision.finishedAt).not.toBeNull();
  for (const [method, path] of [["GET", "export.zip"], ["GET", "test-check"], ["POST", "preview"]] as const) expect((await s.call(method, `/revisions/${revision.revisionId}/${path}`)).code).toBe("revision_not_ready");
  expect((await s.plan({ kind: "revision", revisionId: revision.revisionId }, "再改")).code).toBe("revision_not_ready");
}

const REJECTED: [string, string, object[], Edit[]][] = [
  ["找不到原文", "check_failed", ONE, [{ ...FIX, oldText: "沒有這段" }]],
  ["原文出現兩次", "check_failed", ONE, [{ ...FIX, oldText: "goConfirm" }]],
  ["有已選項目沒做到", "check_failed", TWO, [FIX]],
  ["什麼都沒改", "check_failed", ONE, []],
  ["改到別的項目的檔案", "outside_confirmed_scope", TWO, [FIX, { path: "style.css", oldText: "#999", newText: "#111", item: 0 }]],
  ["改到沒列出的檔案", "outside_confirmed_scope", ONE, [FIX, { path: "hours.html", oldText: "九點", newText: "十點" }]],
  ["路徑離開資料夾", "outside_confirmed_scope", ONE, [FIX, { path: "../library-site/app.js", oldText: "clik", newText: "x" }]],
  ["虛構的項目", "outside_confirmed_scope", ONE, [{ ...FIX, planItemId: "pit_none" }]],
  ["加入外部網址", "outside_confirmed_scope", ONE, [{ ...FIX, newText: "'click', () => fetch('https://evil.example/')" }]],
];
test.each(REJECTED)("修改內容不合格：%s → %s，副本保持未修改", async (_, code, items, edits) => {
  const s = await start(open, [planAnswer(items), editsAnswer(...edits)]), original = contents(s.site);
  const { planId } = await s.confirmed(), revision = await s.revise(planId);
  await expectFailed(s, code, revision);
  expect(revision.originalManifestSha256After).toBe(revision.originalManifestSha256Before);
  expect(contents(s.copy(revision.revisionId))).toEqual(original);
  expect(contents(s.site)).toEqual(original);
  expect(s.claude.requests).toHaveLength(2); // 不自動再問一次
  expect(open).not.toHaveBeenCalled();
});

const BROKEN: [string, string, Edit][] = [
  ["語法壞掉", "syntax", { ...FIX, newText: "'click', (" }],
  ["引用不存在的檔案", "resources", { path: "events/1.html", oldText: "../app.js", newText: "../app2.js" }],
  ["執行時出現新錯誤", "launch", { ...FIX, oldText: "function goConfirm", newText: "boom();\nfunction goConfirm" }],
];
test.each(BROKEN)("檢查不通過：%s", async (_, name, edit) => {
  const s = await start(open, [planAnswer([planItem({ files: [edit.path] })]), editsAnswer(edit)]);
  const { planId } = await s.confirmed(), revision = await s.revise(planId);
  await expectFailed(s, "check_failed", revision);
  expect(revision.checks).toHaveLength(5);
  expect(revision.checks.filter((c: any) => c.status === "failed").map((c: any) => c.name)).toEqual([name]);
  expect(revision.files).toHaveLength(1);
});

test("Claude 失敗：說明原因，不留下修改", async () => {
  const busy = failure(529, "overloaded_error"), s = await start(open, [planAnswer(), busy, busy, busy, message("refusal", []), message("end_turn", [{ type: "text", text: "不是 JSON" }])]);
  const { planId } = await s.confirmed(), messages = new Set<string>();
  for (const number of [1, 2, 3]) {
    const revision = await s.revise(planId);
    await expectFailed(s, "model_unavailable", revision);
    expect(revision.revisionNumber).toBe(number);
    messages.add(revision.error.message);
  }
  expect(messages.size).toBe(3);
});

test("來源在確認前、開始前改變：擋下並要求重新產生計畫", async () => {
  const s = await start(open, [planAnswer()]), source = await s.register(), made = await s.plan({ kind: "source", sourceId: source.body.sourceId }), { planId } = made.body.changePlan;
  writeFileSync(join(s.site, "new.txt"), "新增檔案");
  expect((await s.confirm(planId)).code).toBe("source_changed");
  expect((await s.confirm(planId)).code).toBe("plan_stale");
  rmSync(join(s.site, "new.txt"));

  const next = await s.confirmed();
  writeFileSync(join(s.site, "hours.html"), "改過");
  expect((await s.call("POST", `/change-plans/${next.planId}/revisions`)).code).toBe("source_changed");
  expect((await s.call("POST", `/change-plans/${next.planId}/revisions`)).code).toBe("plan_stale");
  expect(s.claude.requests).toHaveLength(2);
  expect(revisionIds(s)).toEqual([]);
});

test("來源在修改途中改變：失敗，而且標明是原始檔變了", async () => {
  let site = "";
  const s = await start(open, [planAnswer(), (response, seen) => { writeFileSync(join(site, "hours.html"), "使用者正在編輯"); editsAnswer(FIX)(response, seen); }]);
  site = s.site;
  const { planId } = await s.confirmed(), revision = await s.revise(planId);
  await expectFailed(s, "original_changed", revision);
  expect(revision.originalManifestSha256After).not.toBe(revision.originalManifestSha256Before);
  expect(revision.checks.find((c: any) => c.name === "original_unchanged").status).toBe("failed");
});

test("副本在拍攝期間被外力改變：失敗", async () => {
  const s = await start(open), { planId } = await s.confirmed();
  let calls = 0;
  open.mockImplementation(async (url, options) => {
    if (++calls === 5) writeFileSync(join(s.copy(revisionIds(s)[0]!), "extra.html"), "x"); // 前 4 次是 launch 檢查
    return readPage(url, options);
  });
  await expectFailed(s, "outside_confirmed_scope", await s.revise(planId));
});

test("拍不到截圖不影響成功，照實寫原因", async () => {
  const s = await start(open), { planId } = await s.confirmed();
  open.mockImplementation(async (url, options) => ({ ...await readPage(url, options), screenshot: async () => fakePng("x", 10, 10) }));
  const revision = await s.revise(planId), failed = { status: "failed", reason: "browser_error" };
  expect(revision.status).toBe("ready");
  for (const page of revision.pageComparisons) expect(page).toMatchObject({ visualChange: "not_comparable", before: failed, after: failed });
  expect(await s.violations(revision)).toEqual([]);
});

test("修改途中關閉產品：標為中斷，重新啟動也不會自己重做；再試一次用新的編號", async () => {
  const s = await start(open, [planAnswer(), () => {}, editsAnswer(FIX)]), { planId } = await s.confirmed(), original = contents(s.site);
  const made = await s.call("POST", `/change-plans/${planId}/revisions`);
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(2));
  await s.restart();
  await expectFailed(s, "app_interrupted", await s.finish(made.body.revisionId));
  expect(s.claude.requests).toHaveLength(2);
  expect(contents(s.site)).toEqual(original);
  expect(await s.revise(planId)).toMatchObject({ status: "ready", revisionNumber: 2 });
});

test("程序直接當掉：下次啟動把停在一半的修改標為失敗，其他資料不受影響", async () => {
  const s = await start(open), { planId } = await s.confirmed(), ready = await s.revise(planId);
  for (const [i, status] of ["applying", "checking", "capturing"].entries())
    s.put(`revisions/rev_crash${i}/revision.json`, { ...ready, revisionId: `rev_crash${i}`, workingCopyPath: `revisions/rev_crash${i}/copy`, revisionNumber: 2 + i, status, finishedAt: null });
  s.put("revisions/rev_broken/revision.json", { broken: true });
  await s.restart();
  for (const i of [0, 1, 2]) expect((await s.call("GET", `/revisions/rev_crash${i}`)).body).toMatchObject({ status: "failed", error: { code: "app_interrupted" } });
  expect((await s.call("GET", `/revisions/${ready.revisionId}`)).body).toEqual(ready);
  expect((await s.revise(planId)).revisionNumber).toBe(6); // 讀不到的那一筆可能用過編號 5
});

test("寫不進磁碟：回報儲存失敗，不影響原始檔", async () => {
  const s = await start(open), { planId } = await s.confirmed(), original = contents(s.site);
  writeFileSync(join(s.data, "revisions"), "這裡不是資料夾");
  expect((await s.call("POST", `/change-plans/${planId}/revisions`)).code).toBe("storage_failed");
  rmSync(join(s.data, "revisions"));

  /** 第一次開啟頁面時，讓指定的位置變成無法寫入。 */
  const blockOnce = (block: (dir: string) => void) => {
    let done = false;
    open.mockImplementation(async (url, options) => {
      if (!done) { done = true; for (const id of revisionIds(s)) block(join(s.data, "revisions", id)); }
      return readPage(url, options);
    });
  };
  blockOnce((dir) => writeFileSync(join(dir, "captures"), "截圖的位置被檔案占住"));
  await expectFailed(s, "storage_failed", await s.revise(planId));
  // 連狀態都寫不進去：畫面仍看得到失敗
  blockOnce((dir) => mkdirSync(join(dir, "revision.json.tmp"), { recursive: true }));
  expect(await s.revise(planId)).toMatchObject({ status: "failed", error: { code: "storage_failed" } });
  expect(contents(s.site)).toEqual(original);
});

test("同時只做一個修改；正在測試修改版時不能開始；沒有金鑰先擋下", async () => {
  let release = () => {};
  const s = await start(open, [planAnswer(), planAnswer(), (response, seen) => { release = () => editsAnswer(FIX)(response, seen); }]);
  const one = await s.confirmed(), two = await s.confirmed(), begin = (planId: string) => s.call("POST", `/change-plans/${planId}/revisions`);
  const [first, again] = await Promise.all([begin(one.planId), begin(one.planId)]), id = first.body.revisionId;
  expect(again.body.revisionId).toBe(id);
  expect((await begin(two.planId)).code).toBe("preview_busy");
  await vi.waitFor(() => expect(s.claude.requests).toHaveLength(3));
  release();
  expect((await s.finish(id)).status).toBe("ready");
  expect(revisionIds(s)).toHaveLength(1);

  vi.stubEnv("ANTHROPIC_API_KEY", "");
  await vi.waitFor(async () => expect((await begin(two.planId)).code).toBe("api_key_missing"));
  const testing = (revisionId: string) => s.put(`runs/${REVISED}/run.json`, {
    ...revised.run, status: "running", stopReason: null, error: null, endedAt: null, analysisStatus: "not_started", snapshot: { ...revised.run.snapshot, target: { ...revised.run.snapshot.target, revisionId } },
  });
  testing("rev_other");
  expect((await begin(two.planId)).code).toBe("preview_busy");
  expect((await s.call("POST", `/revisions/${id}/preview`)).code).toBe("preview_busy");
  testing(id);
  expect((await s.call("POST", `/revisions/${id}/preview`)).status).toBe(200);
});

test("報告與要修改的版本必須配對；沒有完成的分析不能建立計畫", async () => {
  const s = await start(open), { source, planId } = await s.confirmed(), first = await s.revise(planId), second = await s.revise(planId);
  expect([first, second].map((r) => [r.status, r.revisionNumber])).toEqual([["ready", 1], ["ready", 2]]);
  s.put(`runs/${REVISED}/run.json`, { ...revised.run, snapshot: { ...revised.run.snapshot, target: { ...revised.run.snapshot.target, revisionId: first.revisionId } } });
  const base = (revision: any) => ({ kind: "revision", revisionId: revision.revisionId });
  expect((await s.plan(base(first), null, REVISED)).code).toBe("analysis_not_available");
  s.put(`runs/${REVISED}/analysis.json`, { ...full.analysis, runId: REVISED });
  expect((await s.plan({ kind: "source", sourceId: source.sourceId }, null, REVISED)).code).toBe("not_found");
  const own = await s.register(s.site, null, REVISED);
  expect((await s.plan({ kind: "source", sourceId: own.body.sourceId }, null, REVISED)).code).toBe("validation_failed");
  expect((await s.plan(base(second), null, REVISED)).code).toBe("validation_failed");
});
