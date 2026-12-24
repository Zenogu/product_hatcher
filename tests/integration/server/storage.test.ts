import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "vitest";
import { ApiError } from "../../../src/server/errors.ts";
import { files, openStorage, recoverRuns, StorageDataError, StorageLockedError } from "../../../src/server/storage/index.ts";
import { example, ROOT, tempDir } from "./helpers.ts";

const project = example("project.json"), full = example("run_full/run.json");
const RUN = full.run.runId as string, PROJECT = project.projectId as string;
const rules: any = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);
const code = (want: string) => (error: unknown) => error instanceof ApiError && error.code === want;

/** 以 TypeScript 模組執行另一個程序；印出 ready 後才回傳。 */
async function otherProcess(dir: string, body: string) {
  const source = `import { files, openStorage } from ${JSON.stringify(new URL("src/server/storage/index.ts", ROOT).href)};\nconst dir = process.argv[1];\n${body}`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source, dir], { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  await Promise.race([once(child.stdout, "data"), closed]);
  return { stop: async () => { child.kill("SIGKILL"); await closed; } };
}

describe.concurrent("檔案", () => {
  test("寫入後讀回相同內容；沒有資料回 null；關閉後不再接受", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), s = await openStorage(dir);
    expect(await s.read(files.project(PROJECT))).toBeNull();
    expect(await s.projectIds()).toEqual([]);
    await s.write(files.project(PROJECT), project);
    expect(await s.read(files.project(PROJECT))).toEqual(project);
    const set = example("persona-set.draft.json");
    for (const version of [2, 10, 1]) await s.write(files.personaSet(set.projectId, version), { ...set, version });
    writeFileSync(join(dir, "projects", set.projectId, "persona-sets", "v3.json.tmp"), "{");
    expect(await s.versions(set.projectId, "persona-sets")).toEqual([1, 2, 10]);
    expect(await s.versions(set.projectId, "task-specs")).toEqual([]);
    const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("x")]);
    await s.writePng(files.evidenceImage(RUN, "evd_1"), png);
    expect(await s.readPng(files.evidenceImage(RUN, "evd_1"))).toEqual(png);
    await expect(s.writePng(files.evidenceImage(RUN, "evd_1"), Buffer.from("<html>"))).rejects.toThrow(StorageDataError);
    await s.close();
    await expect(s.read(files.project(PROJECT))).rejects.toThrow("已關閉");
  });

  test("寫到一半被強制結束：原內容完整，下次可正常寫入", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), target = join(dir, "projects", PROJECT, "project.json");
    for (let round = 0; round < 3; round++) {
      const writer = await otherProcess(dir, `
        const s = await openStorage(dir), p = ${JSON.stringify(project)};
        for (let i = 0; ; i++) { await s.write(files.project(p.projectId), { ...p, summary: String(i % 10).repeat(4000) }); if (i === 3) console.log("ready"); }`);
      await new Promise((resolve) => setTimeout(resolve, 15 + round * 7));
      await writer.stop();
      const s = await openStorage(dir);
      expect((await s.read(files.project(PROJECT)))!.summary).toMatch(/^(\d)\1{3999}$/);
      writeFileSync(`${target}.tmp`, '{"projectId":'); // 必定留下半份暫存檔的情況
      expect((await s.read(files.project(PROJECT)))!.summary).toHaveLength(4000);
      await s.write(files.project(PROJECT), project);
      expect(await s.read(files.project(PROJECT))).toEqual(project);
      expect(existsSync(`${target}.tmp`)).toBe(false);
      await s.close();
    }
  }, 30_000);

  test("同時寫入依呼叫順序完成，關閉時會等寫完", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), s = await openStorage(dir);
    const event = (eventSeq: number) => ({ schemaVersion: project.schemaVersion, eventSeq, runId: RUN, occurredAt: project.createdAt, type: "analysis.status_changed", data: { status: "running", message: null } }) as any;
    const mutable = structuredClone(project);
    const work = Array.from({ length: 40 }, (_, i) => { mutable.version = i + 1; return [s.write(files.project(PROJECT), mutable), s.append(files.events(RUN), event(i + 1))]; }).flat();
    mutable.version = 999;
    await s.close();
    await Promise.all(work);
    const again = await openStorage(dir);
    expect((await again.read(files.project(PROJECT)))!.version).toBe(40);
    expect((await again.readLog(files.events(RUN))).map((e) => e.eventSeq)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    await again.close();
  });

  test("一次寫入失敗不影響後面的寫入，並回報 storage_failed", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), s = await openStorage(dir);
    mkdirSync(join(dir, "projects", PROJECT, "project.json", "blocked"), { recursive: true });
    const failed = s.write(files.project(PROJECT), project), next = s.write(files.project("prj_next"), { ...project, projectId: "prj_next" });
    await expect(failed).rejects.toSatisfy(code("storage_failed"));
    await next;
    expect(readdirSync(join(dir, "projects", PROJECT))).toEqual(["project.json"]);
    await s.close();
  });

  test("jsonl 忽略不完整的最後一行，之後附加不會接在半行後面", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), s = await openStorage(dir), path = join(dir, "runs", RUN, "evidence.jsonl");
    const [first, second] = full.evidence;
    await s.append(files.evidence(RUN), first);
    appendFileSync(path, JSON.stringify(second).slice(0, 200));
    expect(await s.readLog(files.evidence(RUN))).toEqual([first]);
    await s.append(files.evidence(RUN), second);
    expect(await s.readLog(files.evidence(RUN))).toEqual([first, second]);
    appendFileSync(path, "{broken}\n");
    await s.append(files.evidence(RUN), second);
    await expect(s.readLog(files.evidence(RUN))).rejects.toThrow(StorageDataError); // 中間損壞不可默默略過
    await s.close();
  });

  test("同一操作以最後一行為準", async ({ expect, onTestFinished }) => {
    const s = await openStorage(tempDir(onTestFinished)), action = full.actions.find((a: any) => a.dispatched);
    const started = { ...action, status: "in_progress", endedAt: null, afterEvidenceId: null, error: null };
    await s.append(files.actions(RUN), started);
    await s.append(files.actions(RUN), action);
    expect(await s.readLog(files.actions(RUN))).toEqual([action]);
    await expect(s.append(files.actions(RUN), { ...started, dispatched: false, click: null })).rejects.toThrow(StorageDataError);
    await s.close();
  });

  test("不符合契約的資料不能寫入，也不會被讀出", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), s = await openStorage(dir), file = files.project(PROJECT);
    for (const bad of [{ ...project, extra: 1 }, { ...project, schemaVersion: "9.0.0" }, { ...project, projectId: "prj_other" }, null])
      await expect(s.write(file, bad)).rejects.toThrow(StorageDataError);
    expect(existsSync(join(dir, "projects"))).toBe(false);
    await s.write(file, project);
    for (const text of ["", "{", "[]", JSON.stringify({ ...project, schemaVersion: "9.0.0" }), JSON.stringify({ ...project, projectId: "prj_other" })]) {
      writeFileSync(join(dir, "projects", PROJECT, "project.json"), text);
      await expect(s.read(file)).rejects.toThrow(StorageDataError);
    }
    await s.close();
  });

  test("識別碼與路徑不能離開資料夾", async ({ expect, onTestFinished }) => {
    const root = tempDir(onTestFinished), dir = join(root, "data"), outside = join(root, "outside"), s = await openStorage(dir);
    for (const id of ["..", "prj_..", "prj_a/../../x", "prj_a\\..\\x", "C:\\x", "", "prj_", "prj_a\n", "run_a", "prj_a:x", "PRJ_a", `prj_${"a".repeat(41)}`]) expect(() => files.project(id), id).toThrow(ApiError);
    for (const id of ["../x", "evd_../x", "x"]) expect(() => files.evidenceImage(RUN, id)).toThrow(ApiError);
    for (const version of [0, -1, 1.5, NaN, "1/../../x" as any]) expect(() => files.personaSet(PROJECT, version)).toThrow(ApiError);
    // 資料夾被換成指到外面的 junction
    mkdirSync(outside);
    mkdirSync(join(dir, "projects"), { recursive: true });
    symlinkSync(outside, join(dir, "projects", PROJECT), "junction");
    await expect(s.write(files.project(PROJECT), project)).rejects.toThrow("離開資料夾");
    expect(readdirSync(outside)).toEqual([]);
    writeFileSync(join(outside, "project.json"), JSON.stringify(project));
    await expect(s.read(files.project(PROJECT))).rejects.toThrow("離開資料夾");
    await s.close();
  });
});

describe.concurrent("單一程序", () => {
  test("使用中時拒絕，換大小寫也一樣；另一個程序被強制結束後，不會殘留鎖而擋住", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished);
    const other = await otherProcess(dir, `await openStorage(dir); console.log("ready"); setInterval(() => {}, 1000);`);
    try { for (const same of [dir, dir.toUpperCase(), join(dir, "x", "..")]) await expect(openStorage(same)).rejects.toThrow(StorageLockedError); } finally { await other.stop(); }
    const s = await openStorage(dir);
    await expect(openStorage(dir)).rejects.toThrow(StorageLockedError);
    await s.close();
    await (await openStorage(dir)).close();
  }, 20_000);
});

describe.concurrent("啟動復原", () => {
  /** 把「人工停止」的範例改回當掉那一刻的樣子。 */
  function crashed() {
    const b = structuredClone(example("run_stopped/run.json"));
    Object.assign(b.run, { status: "running", stopReason: null, stopRequestedAt: null, endedAt: null });
    const running = b.attempts.find((a: any) => a.scheduleStatus === "interrupted");
    Object.assign(running, { scheduleStatus: "running", scheduleReason: null, endedAt: null, actionCount: 0, deadEndCount: 0 });
    for (const a of b.attempts) if (a.scheduleStatus === "not_run") Object.assign(a, { scheduleStatus: "pending", scheduleReason: null });
    const last = b.actions.filter((a: any) => a.attemptId === running.attemptId && a.phase === "task" && a.dispatched).at(-1);
    return { b, running, last, inProgress: { ...last, status: "in_progress", endedAt: null, afterEvidenceId: null, error: null, settled: false, stateChanged: null, urlAfter: null } };
  }

  test("未結束的 Run 標為中斷、保留紀錄，結果符合契約的跨檔規則", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), { b, running, last, inProgress } = crashed(), runId = b.run.runId;
    let s = await openStorage(dir);
    await s.write(files.attempts(runId), b.attempts);
    for (const e of b.evidence) await s.append(files.evidence(runId), e);
    for (const a of b.actions) await s.append(files.actions(runId), a === last ? inProgress : a);
    await s.append(files.events(runId), { schemaVersion: b.schemaVersion, eventSeq: 7, runId, occurredAt: b.run.createdAt, type: "run.status_changed", data: { status: "running", stopReason: null, error: null } });
    await s.write(files.run(runId), b.run);
    await s.write(files.run(RUN), full.run); // 已結束的不動
    await s.close();
    appendFileSync(join(dir, "runs", runId, "actions.jsonl"), '{"half":');

    s = await openStorage(dir);
    expect(await recoverRuns(s)).toEqual({ recovered: [runId], failed: [] });
    const run = (await s.read(files.run(runId)))!, attempts = (await s.read(files.attempts(runId)))!, actions = await s.readLog(files.actions(runId)), evidence = await s.readLog(files.evidence(runId));
    expect(run).toMatchObject({ status: "failed", stopReason: "app_interrupted", error: { code: "app_interrupted" }, snapshotSha256: b.run.snapshotSha256 });
    expect(actions).toHaveLength(b.actions.length);
    expect(actions.find((a) => a.actionId === last.actionId)).toMatchObject({ status: "unknown", progressResult: "indeterminate", error: { code: "interrupted" } });
    expect(evidence).toEqual(b.evidence);
    expect(attempts.map((a) => a.scheduleStatus)).toEqual(b.attempts.map((a: any) => ({ running: "interrupted", pending: "not_run", finished: "finished" })[a.scheduleStatus as string]));
    expect(attempts.find((a) => a.attemptId === running.attemptId)).toMatchObject({ outcome: null, judgment: null, scheduleReason: "app_interrupted" });
    const events = await s.readLog(files.events(runId));
    expect(events.map((e) => e.eventSeq)).toEqual(events.map((_, i) => 7 + i));
    expect(events.at(-1)).toMatchObject({ type: "run.status_changed", data: { status: "failed" } });

    const c = rules.collector();
    rules.bundleRules({ ...b, run, attempts, actions, evidence }, c);
    expect(c.errors.filter((e: any) => /^R(0[1-9]|10|18)$/.test(e.rule))).toEqual([]);
    expect(await s.read(files.run(RUN))).toEqual(full.run);
    expect(await recoverRuns(s)).toEqual({ recovered: [], failed: [] });
    await s.close();
  });

  test("整理問題途中關閉：分析標為失敗、可重試，測試結果不變", async ({ expect, onTestFinished }) => {
    const s = await openStorage(tempDir(onTestFinished));
    await s.write(files.run(RUN), { ...full.run, analysisStatus: "running" });
    expect(await recoverRuns(s)).toEqual({ recovered: [RUN], failed: [] });
    expect(await s.read(files.run(RUN))).toEqual({ ...full.run, analysisStatus: "failed" });
    expect(await s.read(files.analysis(RUN))).toMatchObject({ status: "failed", issues: [] });
    expect(await s.readLog(files.events(RUN))).toMatchObject([{ eventSeq: 1, type: "analysis.status_changed", data: { status: "failed" } }]);
    expect(await recoverRuns(s)).toEqual({ recovered: [], failed: [] });
    await s.close();
  });

  test("一個 Run 損壞時照實回報，其他 Run 仍復原", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), { b } = crashed(), s = await openStorage(dir);
    await s.write(files.run(b.run.runId), b.run); // 還沒寫 attempts 就當掉
    mkdirSync(join(dir, "runs", "run_broken"));
    writeFileSync(join(dir, "runs", "run_broken", "run.json"), "{");
    mkdirSync(join(dir, "runs", "not-a-run"));
    const result = await recoverRuns(s);
    expect(result.recovered).toEqual([b.run.runId]);
    expect(result.failed.map((f) => f.runId)).toEqual(["run_broken"]);
    expect(readFileSync(join(dir, "runs", "run_broken", "run.json"), "utf8")).toBe("{");
    await s.close();
  });
});
