// 從保存的紀錄到兩個匯出端點。離線畫面由 tests/e2e/export.spec.ts 用真正的瀏覽器檢查。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { beforeAll, describe, expect as globalExpect, test, vi, type onTestFinished } from "vitest";
import { buildApp } from "../../../src/server/app.ts";
import { loadConfig } from "../../../src/server/config.ts";
import { exportZip } from "../../../src/server/export/index.ts";
import { createSecrets } from "../../../src/server/secrets/index.ts";
import { openStorage } from "../../../src/server/storage/index.ts";
import { validator } from "../../../src/shared/contracts.ts";
import * as cases from "../../unit/report/fixtures.ts";
import { ROOT, tempDir } from "../server/helpers.ts";
import { hostile, picture, seed } from "./support.ts";

const KEY = "sk-ant-FAKE-EXPORT-0001", HOST = "127.0.0.1:4310", USER = "fake-export-user", PASSWORD = `假"密碼&\\1`;
type Finished = typeof onTestFinished;
const rules: any = await import(new URL("contracts/scripts/rules.mjs", ROOT).href);
beforeAll(() => { vi.stubEnv("ANTHROPIC_API_KEY", KEY); return () => vi.unstubAllEnvs(); });

async function setup(data: any, finished: Finished, options?: Parameters<typeof seed>[2]) {
  const dir = tempDir(finished), config = { ...loadConfig(), dataDir: join(dir, "data"), secretsDir: join(dir, "secrets") }, log: string[] = [];
  await seed(config.dataDir, data, options);
  const app = await buildApp({ config, webRoot: dir, logStream: { write: (line) => { log.push(line); } } });
  finished(() => app.close());
  const call = (path: string, more: object = {}) => app.inject({ url: `/api/v1${path}`, headers: { host: HOST, origin: `http://${HOST}`, "x-uxt-request": "1" }, ...more });
  /** 兩個端點都必須拒絕，而且理由相同；回傳說明文字。 */
  const refused = async (runId = data.run.runId) => {
    const replies = await Promise.all(["zip", "json"].map((type) => call(`/runs/${runId}/export.${type}`)));
    const details = replies.map((r) => {
      globalExpect(r.statusCode, r.body.slice(0, 200)).toBe(500);
      globalExpect(validator("error.schema.json")(r.json())).toBe(true);
      globalExpect(r.json().error.code).toBe("export_failed");
      globalExpect(r.headers["content-disposition"]).toBeUndefined();
      return r.json().error.details as { path: string; message: string }[];
    });
    globalExpect(details[0]).toEqual(details[1]);
    globalExpect(details[0]!.length).toBeGreaterThan(0);
    return details[0]!;
  };
  return { dir, config, app, call, refused, log };
}
/** 端點以外直接組 ZIP，用假的報告程式，不依賴 npm run build。 */
async function pack(data: any, finished: Finished) {
  const dir = tempDir(finished), config = { dataDir: join(dir, "data"), secretsDir: join(dir, "secrets") }, bundle = join(dir, "bundle");
  await seed(config.dataDir, data);
  mkdirSync(bundle);
  writeFileSync(join(bundle, "report.js"), "/*程式*/");
  writeFileSync(join(bundle, "report.css"), "/*樣式*/");
  const storage = await openStorage(config.dataDir);
  try {
    const { fileName, chunks } = await exportZip({ storage, secrets: createSecrets(config.secretsDir), config, bundleDir: pathToFileURL(`${bundle}/`) }, data.run.runId);
    return { fileName, entries: unzipSync(Buffer.concat(chunks)) };
  } finally { await storage.close(); }
}
const change = (edit: (d: any) => void, data = cases.example("run_full")) => { edit(data); return data; };

describe.concurrent("可以匯出", () => {
  for (const [name, make, completeness] of [
    ["完整", () => cases.example("run_full"), "full"], ["停止且尚未分析", () => cases.example("run_stopped"), "partial"], ["修改版", () => cases.example("run_revised"), "full"],
    ["執行失敗", cases.aborted, "partial"], ["本工具中途關閉", cases.closed, "partial"], ["分析失敗", cases.analysisFailed, "full"], ["停止後手動分析", cases.partialAnalyzed, "partial"],
    ["什麼都沒執行", cases.nothingRun, "partial"], ["含惡意 HTML", hostile, "full"],
  ] as const) test(`${name}：ZIP 與 JSON 內容相同，全部符合契約規則`, async ({ expect, onTestFinished }) => {
    const data = make(), { runId } = data.run, t = await setup(data, onTestFinished);
    const response = await t.call(`/runs/${runId}/export.json`), online = (await t.call(`/runs/${runId}/report`)).json();
    expect(response.statusCode, response.body.slice(0, 500)).toBe(200);
    expect(response.headers).toMatchObject({ "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${runId}.json"`, "cache-control": "no-store" });
    expect({ ...response.json(), exportedAt: null }).toEqual({ ...online, exportedAt: null });
    expect(response.json().completeness).toBe(completeness);

    const { fileName, entries } = await pack(data, onTestFinished), json = Buffer.from(entries["run.json"]!).toString();
    expect(fileName).toBe(`${runId}.zip`);
    expect(Object.keys(entries)).toEqual(["report.html", "run.json", ...data.evidence.map((e: any) => `evidence/${e.evidenceId}.png`)]);
    expect({ ...JSON.parse(json), exportedAt: null }).toEqual({ ...online, exportedAt: null });
    const embedded = /id="report-data">([^<]*)<\/script>/.exec(Buffer.from(entries["report.html"]!).toString())![1]!;
    expect(JSON.stringify(JSON.parse(embedded))).toBe(json);

    const c = rules.collector();
    rules.bundleRules(JSON.parse(json), c, (path: string) => entries[path] && Buffer.from(entries[path]));
    expect(c.errors).toEqual([]);
  });
});

describe.concurrent("拒絕匯出並說明", () => {
  test("找不到與尚未結束的測試", async ({ expect, onTestFinished }) => {
    const t = await setup(cases.example("run_full"), onTestFinished), running = change((d) => {
      Object.assign(d.run, { runId: "run_active", status: "pending", startedAt: null, endedAt: null, stopReason: null, analysisStatus: "not_started" });
    });
    mkdirSync(join(t.config.dataDir, "runs", "run_active"));
    writeFileSync(join(t.config.dataDir, "runs", "run_active", "run.json"), JSON.stringify(running.run));
    for (const type of ["zip", "json"]) {
      for (const id of ["run_none", "..%2Frun_full"]) expect((await t.call(`/runs/${id}/export.${type}`)).json().error.code).toBe("not_found");
      expect((await t.call(`/runs/run_active/export.${type}`)).json().error.code).toBe("run_not_finished");
    }
  });

  test("圖片不見、內容被換掉或只剩一半", async ({ expect, onTestFinished }) => {
    const t = await setup(cases.example("run_full"), onTestFinished, {
      without: ["evd_full-001"], images: { "evd_full-002": picture("run_full", "evd_full-005"), "evd_full-003": picture("run_full", "evd_full-003").subarray(0, 12) },
    });
    const text = (await t.refused()).map((d) => d.message).join("\n");
    for (const n of [1, 2, 3]) expect(text).toContain(`evidence/evd_full-00${n}.png 檔案不存在或內容不符`);
    expect(text).not.toContain("evd_full-004");
  });

  for (const [name, edit, wanted] of [
    ["操作引用不存在的證據", (d: any) => { d.actions[3].afterEvidenceId = "evd_none"; }, "R08"],
    ["問題引用不存在的證據", (d: any) => { d.analysis.issues[0].evidenceIds = ["evd_none"]; }, "R08"],
    ["測試設定事後被改過", (d: any) => { d.run.snapshot.project.summary = "改過"; }, "R02"],
    ["證據紀錄的雜湊不符", (d: any) => { d.evidence[0].sha256 = "0".repeat(64); }, "R15"],
    ["圖片檔名不是證據代號", (d: any) => { d.evidence[0].resourcePath = "evidence/CON.png"; }, "圖片檔名不正確"],
    ["少了任務紀錄", (d: any) => { d.attempts.pop(); }, "不符合報告格式"],
  ] as const) test(name, async ({ expect, onTestFinished }) => {
    const t = await setup(change(edit), onTestFinished);
    expect((await t.refused()).map((d) => d.message).join("\n")).toContain(wanted);
  });

  test("紀錄檔損壞", async ({ expect, onTestFinished }) => {
    const t = await setup(cases.example("run_full"), onTestFinished);
    writeFileSync(join(t.config.dataDir, "runs", "run_full", "attempts.json"), "[{");
    expect((await t.refused())[0]!.message).toBe("這一輪保存的紀錄損壞，沒有匯出。");
  });

  test("金鑰、保存的帳號與密碼、本機路徑：指出位置，回應與日誌都不含內容", async ({ expect, onTestFinished }) => {
    const secrets = [`連線用 ${KEY}`, `以 ${USER} 登入`, `?p=${encodeURIComponent(PASSWORD)}`, "見 C:\\Users\\someone\\a.txt"];
    const t = await setup(change((d) => { secrets.forEach((text, i) => { d.actions[i].modelReason = text; }); }), onTestFinished);
    expect((await t.call("/credentials", { method: "POST", payload: { label: "讀者", username: USER, password: PASSWORD } })).statusCode).toBe(201);
    const details = await t.refused();
    expect(details.map((d) => d.path)).toEqual(secrets.map((_, i) => `/actions/${i}/modelReason`));
    expect(details.map((d) => /檔案路徑/.test(d.message))).toEqual([false, false, false, true]);
    const output = JSON.stringify(details) + t.log.join("");
    for (const text of [KEY, USER, PASSWORD, encodeURIComponent(PASSWORD), "someone", t.dir, "FAKE"]) expect(output).not.toContain(text);
  }, 30_000);

  test("有測試帳號無法解密：不能確認就不匯出，移除後恢復", async ({ expect, onTestFinished }) => {
    const t = await setup(cases.example("run_full"), onTestFinished);
    const { credentialRef } = (await t.call("/credentials", { method: "POST", payload: { label: "讀者", username: USER, password: PASSWORD } })).json();
    const file = join(t.config.secretsDir, "credentials", `${credentialRef}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), credentialRef: "cred_other", encrypted: "AAAA" }));
    writeFileSync(join(t.config.secretsDir, "credentials", "cred_other.json"), readFileSync(file));
    expect((await t.refused())[0]!.message).toContain("「讀者」無法解密");
    for (const ref of [credentialRef, "cred_other"]) expect((await t.call(`/credentials/${ref}`, { method: "DELETE" })).statusCode).toBe(204);
    expect((await t.call("/runs/run_full/export.json")).statusCode).toBe(200);
  }, 30_000);

  test("離線報告的程式還沒建置：說明要先做什麼", async ({ expect, onTestFinished }) => {
    const dir = tempDir(onTestFinished), config = { dataDir: join(dir, "data"), secretsDir: join(dir, "secrets") };
    await seed(config.dataDir, cases.example("run_full"));
    const storage = await openStorage(config.dataDir);
    onTestFinished(() => storage.close());
    await expect(exportZip({ storage, secrets: createSecrets(config.secretsDir), config, bundleDir: pathToFileURL(`${dir}/none/`) }, "run_full"))
      .rejects.toMatchObject({ code: "export_failed", details: [{ message: expect.stringContaining("npm run build") }] });
  });
});
