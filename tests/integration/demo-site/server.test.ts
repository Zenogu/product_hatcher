// 伺服器的界線與錯誤注入，以及 expected/ 是否符合契約。不使用瀏覽器。
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { describe, test } from "vitest";
import catalog from "../../../contracts/catalog/reason-codes.v1.json" with { type: "json" };
import common from "../../../contracts/schemas/common.schema.json" with { type: "json" };
import { loadExpected } from "../../../demo-site/expected/index.ts";
import { DEMO_ACCOUNTS, FAULT_PRESETS, SITES, startDemoSite, type DemoSite, type DemoSiteOptions, type SiteId } from "../../../demo-site/server.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { deriveOutcome, deriveReviewReasons } from "../../../src/shared/derive.ts";
import { copyOf, revisedCopy, scenarioDir } from "./walk.ts";

const ROOT = new URL("../../../", import.meta.url);
const all = loadExpected();
const filesIn = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => f.replaceAll("\\", "/")).filter((f) => /\.\w+$/.test(f));

async function using(options: DemoSiteOptions, run: (site: DemoSite) => Promise<void>) {
  const site = await startDemoSite(options);
  try { await run(site); } finally { await site.close(); }
}
/** 不經過 fetch 的網址整理，原封不動送出路徑。 */
const raw = (site: DemoSite, path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
  request({ host: "127.0.0.1", port: site.port, path }, (response) => {
    let body = "";
    response.setEncoding("utf8").on("data", (chunk: string) => { body += chunk; }).on("end", () => resolve({ status: response.statusCode!, body }));
  }).on("error", reject).end();
});
const canConnect = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ host, port, timeout: 2000 });
  const done = (ok: boolean) => { socket.destroy(); resolve(ok); };
  socket.on("connect", () => done(true)).on("error", () => done(false)).on("timeout", () => done(false));
});
const signIn = (site: DemoSite, id: SiteId, account: string, password: string) =>
  fetch(site.url(id, "login"), { method: "POST", body: new URLSearchParams({ account, password }), redirect: "manual" });
function cli(...args: string[]) {
  const child = spawn(process.execPath, ["demo-site/server.ts", ...args], { cwd: ROOT });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  return { child, closed: once(child, "close"), output: () => output };
}

describe.concurrent("伺服器", () => {
  test("只接受 127.0.0.1 的連線，關閉後不再回應", async ({ expect }) => {
    const site = await startDemoSite();
    const others = Object.values(networkInterfaces()).flatMap((list) => list ?? []).filter((a) => !a.internal && !a.address.startsWith("fe80")).map((a) => a.address);
    const reachable = await Promise.all(["127.0.0.1", "::1", ...others].map(async (host) => ((await canConnect(host, site.port)) ? host : null)));
    await site.close();
    expect(reachable.filter(Boolean)).toEqual(["127.0.0.1"]);
    expect(await canConnect("127.0.0.1", site.port)).toBe(false);
  });

  test("不提供 expected/、伺服器原始碼與資料夾以外的檔案", ({ expect }) => using({}, async (site) => {
    const paths = ["/", "/expected/", "/expected/F02.json", "/F02/", "/F02/index.html", "/scenarios/F02/index.html", "/server.ts", "/README.md",
      ...["../expected/F02.json", "../../expected/F02.json", "../../server.ts", "../F03/index.html", "../../../package.json"].flatMap((p) => [p, p.replaceAll("/", "%2f"), p.replaceAll("/", "\\"), p.replaceAll("/", "%5c"), p.replaceAll(".", "%2e")]).map((p) => `/pickup/${p}`),
      "/pickup//reserve.js", "/pickup/./reserve.js", "/pickup/reserve.js::$DATA", "/pickup/C:/Windows/win.ini", "/pickup/reserve.js%00.html", "/pickup/.git", "/%E0%A4%A"];
    for (const path of paths) {
      const { status, body } = await raw(site, path);
      expect([400, 404], path).toContain(status);
      expect(body, path).not.toMatch(/outcomeReason|startDemoSite|next-button/);
    }
    expect((await raw(site, "/pickup/reserve.js")).status).toBe(200);
  }));

  test("資料夾內的連結不能指到外面", async ({ expect }) => {
    const copy = copyOf("F02", (dir) => { mkdirSync(join(dir, "ok")); writeFileSync(join(dir, "ok", "a.html"), "ok"); symlinkSync(join(scenarioDir("F01")), join(dir, "linked"), "junction"); });
    try {
      await using({ roots: { F02: copy.dir } }, async (site) => {
        expect((await fetch(site.url("F02", "ok/a.html"))).status).toBe(200);
        expect((await fetch(site.url("F02", "linked/index.html"))).status).toBe(404);
      });
    } finally { copy.remove(); }
  });

  test("頁面、網址與標頭都不透露情境編號、答案或假帳號", ({ expect }) => using({}, async (site) => {
    const answers = [...catalog.reasons, ...catalog.loopStopReasons].map((r) => r.code);
    const forbidden = new RegExp(`F0\\d|F10|INJECT|情境|示範|測試|故意|預期|scenario|expected|fixture|\\bbug|todo|fixme|${answers.join("|")}|${Object.values(DEMO_ACCOUNTS).flatMap((a) => [a.account, a.password]).join("|")}`, "i");
    for (const id of Object.keys(SITES) as SiteId[]) for (const file of filesIn(scenarioDir(id))) {
      const url = site.url(id, file), response = await fetch(url, { redirect: "manual" });
      expect(`${new URL(url).pathname}\n${JSON.stringify([...response.headers])}\n${await response.text()}`, `${id}/${file}`).not.toMatch(forbidden);
    }
    // F02 是修改來源，原始碼不得有任何註解。
    for (const file of filesIn(scenarioDir("F02"))) expect(readFileSync(join(scenarioDir("F02"), file), "utf8"), file).not.toMatch(/<!--|\/\*|^\s*\/\//m);
  }));

  test("F02 可以單獨使用：沒有引用資料夾以外的檔案", ({ expect }) => {
    const files = filesIn(scenarioDir("F02"));
    for (const file of files.filter((f) => f.endsWith(".html"))) {
      const links = [...readFileSync(join(scenarioDir("F02"), file), "utf8").matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]!);
      expect(links.filter((link) => !files.includes(link)), file).toEqual([]);
    }
  });

  test("登入：密碼錯誤、沒有資料、沒有權限與有資料各自不同，工作階段互不相通", ({ expect }) => using({}, async (site) => {
    expect((await signIn(site, "F03", "demo-buyer", "FAKE-wrong")).headers.get("location")).toBe("login.html?failed");
    expect((await signIn(site, "F03", DEMO_ACCOUNTS.member.account, DEMO_ACCOUNTS.member.password)).headers.get("location")).toBe("login.html?failed");
    expect((await fetch(site.url("F03", "orders.html"), { redirect: "manual" })).headers.get("location")).toBe("login.html");
    const orders = async (id: "buyer" | "newcomer" | "restricted") => {
      const cookie = (await signIn(site, "F03", DEMO_ACCOUNTS[id].account, DEMO_ACCOUNTS[id].password)).headers.get("set-cookie")!.split(";")[0]!;
      expect((await fetch(site.url("F10", "welcome.html"), { headers: { cookie }, redirect: "manual" })).status).toBe(303);
      return { cookie, data: await (await fetch(site.url("F03", "orders.json"), { headers: { cookie } })).json() as { access: string; orders: unknown[] } };
    };
    const [buyer, newcomer, restricted] = await Promise.all([orders("buyer"), orders("newcomer"), orders("restricted")]);
    expect([buyer.data.orders.length, newcomer.data, restricted.data.access]).toEqual([1, { access: "ok", orders: [] }, "denied"]);
    expect(JSON.stringify(site.requests)).not.toContain("FAKE");
    site.reset();
    expect((await fetch(site.url("F03", "orders.html"), { headers: { cookie: buyer.cookie }, redirect: "manual" })).status).toBe(303);
    expect((await fetch(site.url("F03", "login"), { method: "POST", body: "x".repeat(5000) })).status).toBe(413);
    expect((await fetch(site.url("F03"), { method: "DELETE" })).status).toBe(405);
  }));

  test("錯誤注入：次數、恢復、慢回應、斷線與不回應", ({ expect }) => using({ faults: [{ path: "sports/courses.html", kind: "error", status: 502, after: 1, times: 2 }] }, async (site) => {
    const status = async (page = "courses.html") => (await fetch(site.url("F04", page))).status;
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) seen.push(await status());
    expect(seen).toEqual([200, 502, 502, 200]);
    site.setFaults(["site-disconnect"]);
    await expect(status()).rejects.toThrow();
    expect((await fetch(site.url("F01"))).status).toBe(200);
    site.setFaults([{ path: "sports/courses.json", kind: "slow", delayMs: 300 }]);
    const started = performance.now();
    expect(await status("courses.json")).toBe(200);
    expect(performance.now() - started).toBeGreaterThan(280);
    site.setFaults(["page-hang"]);
    await expect(fetch(site.url("F04", "courses.html"), { signal: AbortSignal.timeout(300) })).rejects.toThrow();
    site.setFaults([]);
    expect(await status()).toBe(200);
    expect(() => site.setFaults(["沒有這個" as never])).toThrow("沒有這個錯誤注入");
  }));

  test("還有請求等待中也能立刻關閉", async ({ expect }) => {
    const site = await startDemoSite({ faults: ["page-hang", "data-slow"] });
    const waiting = ["courses.html", "courses.json"].map((page) => fetch(site.url("F04", page)).then(() => "回應", () => "中斷"));
    await expect.poll(() => site.requests.length).toBe(2);
    const started = performance.now();
    await site.close();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(await Promise.all(waiting)).toEqual(["中斷", "中斷"]);
  });

  test("指令列：可啟動、可注入錯誤，參數錯誤時說明原因", { timeout: 20_000 }, async ({ expect }) => {
    const running = cli("--port", "0", "--fault", "page-503");
    try {
      await expect.poll(running.output, { timeout: 10_000 }).toContain("/reading-club/");
      const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(running.output())![0];
      expect((await fetch(`${origin}/sports/courses.html`)).status).toBe(503);
      const port = new URL(origin).port;
      const failures = await Promise.all([["--port", port], ["--port", "4312"], ["--port", "abc"], ["--fault", "x"], ["--root", "F99=x"]].map(async (args) => {
        const failed = cli(...args);
        return [(await failed.closed)[0], failed.output()] as const;
      }));
      expect(failures.map(([code]) => code)).toEqual([1, 1, 1, 1, 1]);
      ["已被其他程式使用", "保留給本工具", "--port 必須是", "沒有這個錯誤注入", "--root 的格式"].forEach((text, i) => expect(failures[i]![1]).toContain(text));
    } finally { running.child.kill(); await running.closed; }
  });
});

describe("預期結果", () => {
  const reasons = { blocked: common.$defs.blockedReason.enum, error: common.$defs.executionErrorReason.enum } as Parameters<typeof deriveOutcome>[1];
  const evalIds = new Set(readdirSync(new URL("evals/cases/", ROOT)).flatMap((f) => (JSON.parse(readFileSync(new URL(`evals/cases/${f}`, ROOT), "utf8")) as { id: string }[]).map((c) => c.id)));

  test("F01～F10 與惡意指令各有一份，引用的評估案例存在", ({ expect }) => {
    expect(all.map((e) => e.scenario).sort()).toEqual([...Array.from({ length: 10 }, (_, i) => `F${String(i + 1).padStart(2, "0")}`), "INJECT"]);
    for (const e of all) {
      expect(e.evalCases.filter((id) => !evalIds.has(id)), e.scenario).toEqual([]);
      expect(e.checks.program.length && e.checks.humanOrAi.length, e.scenario).toBeTruthy();
    }
  });

  test.for(all.flatMap((e) => e.cases.map((item) => ({ name: `${e.scenario} ${item.id}`, e, item }))))("$name：結果與原因碼符合契約，並能由契約規則算出", ({ e, item }, { expect }) => {
    const task = e.tasks.find((t) => t.id === item.task)!;
    expect(item.results.length && item.evidence.length).toBeTruthy();
    for (const fault of item.setup.faults ?? []) if (typeof fault === "string") expect(FAULT_PRESETS).toHaveProperty(fault);
    for (const r of item.results) {
      const check = (name: string, value: unknown) => value === null || expect(validator(`common.schema.json#/$defs/${name}`)(value), `${name}：${String(value)}`).toBe(true);
      check("scheduleStatus", r.scheduleStatus); check("scheduleReason", r.scheduleReason); check("stopReason", r.stopReason); check("outcome", r.outcome); check("blockedReason", r.blockedReason);
      if (r.outcome) expect(catalog.reasons.find((x) => x.code === r.outcomeReason)?.outcome).toBe(r.outcome);
      const ids = Object.keys(r.criteria), judged = ids.length > 0;
      if (judged) expect(ids).toEqual(task.successCriteria.map((c) => c.id));
      const judgment = judged ? { criteria: Object.values(r.criteria).map((verdict) => ({ verdict })), blockedReason: r.blockedReason } : null;
      const input = { scheduleStatus: r.scheduleStatus, stopReason: r.stopReason, judgmentStatus: judged ? "judged" : "not_judged", judgment } as unknown as Parameters<typeof deriveOutcome>[0];
      expect(deriveOutcome(input, reasons)).toEqual({ outcome: r.outcome, outcomeReason: r.outcomeReason });
      expect(deriveReviewReasons({ outcome: r.outcome, stopReason: r.stopReason, judgment, deadEndCount: 99 } as unknown as Parameters<typeof deriveReviewReasons>[0], 1)).toEqual(r.reviewReasons);
    }
  });

  test("任務可直接放進任務說明書，目標不透露步驟中的入口文字", ({ expect }) => {
    const valid = validator("task-specification.schema.json#/$defs/task");
    for (const e of all) for (const t of e.tasks) {
      const origin = "http://127.0.0.1:4400";
      const ok = valid({
        taskId: `tsk_${t.id}`, name: e.title, goal: t.goal, personaScope: "all", availableData: t.availableData,
        startConditions: { startUrl: `${origin}/${t.startPage}`, session: "fresh", login: "not_required", credentialRef: null, requiredData: [], prerequisiteTaskIds: [] },
        successCriteria: t.successCriteria.map(({ id, ...rest }) => ({ criterionId: `crt_${id}`, ...rest })), maxActions: 30, noProgressLimit: 3,
        allowedScope: { origins: [origin], description: "只瀏覽這個網站" },
        stopBoundaries: t.stopBoundaries.map((b, i) => ({ boundaryId: `bnd_${i}`, ...b })), missingConditionHandling: "回報缺少的條件",
      });
      expect(valid.errors ?? [], `${e.scenario}/${t.id}`).toEqual([]);
      expect(ok).toBe(true);
      const labels = e.cases.filter((c) => c.task === t.id).flatMap((c) => c.steps.map((s) => s.label)).filter((l) => typeof l === "string");
      expect(labels.filter((l) => t.goal.includes(l) && !t.availableData.some((d) => d.includes(l))), `${e.scenario}/${t.id}`).toEqual([]);
      const text = filesIn(scenarioDir(e.site)).map((f) => readFileSync(join(scenarioDir(e.site), f), "utf8")).join("\n");
      for (const label of t.stopBoundaries.flatMap((b) => b.blockedLabels)) expect(text, label).toContain(label);
    }
  });

  test("F07 的參考修正只改一個檔案，原始檔不變", ({ expect }) => {
    const read = (dir: string) => Object.fromEntries(filesIn(dir).map((f) => [f, readFileSync(join(dir, f), "utf8")]));
    const before = read(scenarioDir("F02")), copy = revisedCopy();
    try {
      const after = read(copy.dir);
      expect(Object.keys(before).filter((f) => before[f] !== after[f])).toEqual(["reserve.js"]);
      expect(read(scenarioDir("F02"))).toEqual(before);
    } finally { copy.remove(); }
  });
});
