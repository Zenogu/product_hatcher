// 設定、金鑰與測試帳號：真正的 DPAPI、真正的後端程序，以及本機假 Claude。
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { buildApp } from "../../../src/server/app.ts";
import { loadConfig } from "../../../src/server/config.ts";
import { createSecrets } from "../../../src/server/secrets/index.ts";
import { createRedactor, MASK } from "../../../src/server/secrets/redact.ts";
import { validator } from "../../../src/shared/contracts.ts";
import { failure, fakeClaude, modelInfo, ROOT, tempDir } from "./helpers.ts";

const KEY = "sk-ant-FAKE-SECRET-KEY-7f3a", KEY2 = "sk-ant-FAKE-SECRET-KEY-2222", USER = "FAKE-SECRET-USER-測試", PASSWORD = 'FAKE-SECRET-PASS-"引號\\ &密碼';
const MARKERS = [KEY, KEY2, USER, PASSWORD].flatMap((v) => [v, JSON.stringify(v).slice(1, -1), Buffer.from(v).toString("base64").replace(/.{0,3}=*$/, "")]).concat("FAKE-SECRET");
const leaks = (text: string) => MARKERS.filter((m) => text.includes(m));
const allFiles = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile());

afterEach(() => vi.unstubAllEnvs());

async function start(handlers: Parameters<typeof fakeClaude>[0]) {
  const dir = tempDir(), claude = await fakeClaude(handlers), log: string[] = [];
  const config = { ...loadConfig({ UXT_DATA_DIR: join(dir, "data"), UXT_SECRETS_DIR: join(dir, "secrets") }), modelBaseUrl: claude.url };
  const app = await buildApp({ config, logStream: { write: (line) => { log.push(line); } } });
  onTestFinished(() => app.close()); // 比刪除暫存資料夾先執行
  const host = `127.0.0.1:${config.port}`, seen: string[] = [];
  const call = async (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: object) => {
    const response = await app.inject({ method, url: `/api/v1${url}`, headers: { host, origin: `http://${host}`, "x-uxt-request": "1" }, ...(payload && { payload }) });
    seen.push(response.body);
    if (response.statusCode >= 400) expect(validator("error.schema.json")(response.json())).toBe(true);
    return { status: response.statusCode, body: response.body ? response.json() : null };
  };
  return { dir, claude, config, app, call, output: () => seen.join("\n") + log.join("") };
}

describe("金鑰", () => {
  test("確認可用後加密保存、重新啟動仍在、環境變數優先、可移除", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const s = await start([modelInfo]);
    expect((await s.call("GET", "/settings")).body).toMatchObject({ apiKeyConfigured: false, apiKeySource: null });
    expect(await s.call("PUT", "/settings/api-key", { apiKey: `  ${KEY}\n` })).toMatchObject({ status: 200, body: { apiKeyConfigured: true, apiKeySource: "local_store" } });
    expect(s.claude.requests[0]!.headers.authorization).toBe(`Bearer ${KEY}`);

    const reopened = createSecrets(s.config.secretsDir);
    expect(await reopened.apiKey()).toBe(KEY);
    vi.stubEnv("ANTHROPIC_API_KEY", KEY2);
    expect(await reopened.apiKey()).toBe(KEY2);
    expect((await s.call("GET", "/settings")).body.apiKeySource).toBe("environment");
    expect((await s.call("DELETE", "/settings/api-key")).body.apiKeySource).toBe("environment"); // 只移除本機保存的
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect((await s.call("GET", "/settings")).body).toMatchObject({ apiKeyConfigured: false, apiKeySource: null });
    expect(allFiles(s.config.secretsDir)).toEqual([]);
    expect((await s.call("DELETE", "/settings/api-key")).status).toBe(200); // 重複移除不是錯誤
    await s.app.close();
    expect(leaks(s.output())).toEqual([]);
  }, 30_000);

  test("金鑰無效或連不上時不儲存，原本的金鑰不變", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const s = await start([modelInfo, failure(401, "authentication_error", `bad ${KEY2}`), failure(500, "api_error")]);
    await s.call("PUT", "/settings/api-key", { apiKey: KEY });
    expect(await s.call("PUT", "/settings/api-key", { apiKey: KEY2 })).toMatchObject({ status: 409, body: { error: { code: "api_key_rejected" } } });
    expect(await s.call("PUT", "/settings/api-key", { apiKey: KEY2 })).toMatchObject({ status: 503, body: { error: { code: "model_unavailable" } } });
    expect(await s.call("PUT", "/settings/api-key", { apiKey: `${KEY2}\nx-evil: 1` })).toMatchObject({ body: { error: { code: "api_key_rejected" } } });
    expect(await s.call("PUT", "/settings/api-key", { apiKey: "short" })).toMatchObject({ status: 400 });
    expect(await createSecrets(s.config.secretsDir).apiKey()).toBe(KEY);
    await s.app.close();
    expect(leaks(s.output())).toEqual([]);
  }, 30_000);

  test("保存的檔案損壞時視為沒有金鑰，可以重新設定", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const dir = tempDir();
    for (const text of ["{", "{}", '{"encrypted":"AAAA"}', `{"encrypted":"'; exit 0"}`]) {
      writeFileSync(join(dir, "api-key.json"), text);
      expect(await createSecrets(dir).apiKeySource()).toBeNull();
    }
    const secrets = createSecrets(dir);
    await secrets.saveApiKey(KEY);
    expect(await createSecrets(dir).apiKey()).toBe(KEY);
  }, 30_000);

  test("機密不可放在資料夾內；Claude 位址只能改成本機", () => {
    expect(() => loadConfig({ UXT_DATA_DIR: "C:\\d", UXT_SECRETS_DIR: "C:\\d\\secrets" })).toThrow("UXT_SECRETS_DIR");
    expect(() => loadConfig({ UXT_DATA_DIR: "C:\\d", UXT_SECRETS_DIR: "C:\\d" })).toThrow("UXT_SECRETS_DIR");
    expect(loadConfig({ UXT_DATA_DIR: "C:\\d", UXT_SECRETS_DIR: "C:\\d2" }).modelBaseUrl).toBe("https://api.anthropic.com");
    for (const url of ["https://evil.example", "http://127.0.0.1:1@evil.example", "http://127.0.0.1.evil.example:1"]) expect(() => loadConfig({ UXT_MODEL_BASE_URL: url })).toThrow("UXT_MODEL_BASE_URL");
  });
});

test("測試帳號：新增、列出、填入、遮蔽、刪除", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", KEY);
  const s = await start([modelInfo]);
  const created = await s.call("POST", "/credentials", { label: "測試會員", username: USER, password: PASSWORD });
  expect(created).toMatchObject({ status: 201, body: { label: "測試會員", credentialRef: expect.stringMatching(/^cred_/) } });
  const ref = created.body.credentialRef as string;
  expect((await s.call("GET", "/credentials")).body).toEqual({ items: [{ credentialRef: ref, label: "測試會員" }] });
  expect(await s.call("POST", "/credentials", { label: "x", username: USER })).toMatchObject({ status: 400 });

  const secrets = createSecrets(s.config.secretsDir);
  expect(await secrets.login(ref)).toEqual({ username: USER, password: PASSWORD });
  expect(await secrets.login("cred_none")).toBeNull();
  expect(await secrets.login("../api-key")).toBeNull();
  const redact = await secrets.redactor();
  expect(redact(`a ${USER} b ${PASSWORD} c ${KEY} d ${encodeURIComponent(PASSWORD)} e ${JSON.stringify(PASSWORD)}`)).toBe(`a ${MASK} b ${MASK} c ${MASK} d ${MASK} e "${MASK}"`);

  for (const bad of ["cred_none", "..%2Fapi-key", "cred_..%5Cx"]) expect(await s.call("DELETE", `/credentials/${bad}`)).toMatchObject({ status: 404, body: { error: { code: "not_found" } } });
  expect((await s.call("DELETE", `/credentials/${ref}`)).status).toBe(204);
  expect((await s.call("DELETE", `/credentials/${ref}`)).status).toBe(404);
  expect((await s.call("GET", "/credentials")).body).toEqual({ items: [] });
  await s.app.close();
  expect(leaks(s.output())).toEqual([]);
}, 30_000);

test("遮蔽較長的值優先，並涵蓋沒登記的 Claude 金鑰", () => {
  const redact = createRedactor(["abcd", "abcdef", "x"]);
  expect(redact("abcdef abcd x sk-ant-other_1")).toBe(`${MASK} ${MASK} x ${MASK}`);
});

test("真正的程序：回應、日誌、data 資料夾與命令列都沒有機密；第二個程序被拒；強制結束後可再啟動", async () => {
  const dir = tempDir(), claude = await fakeClaude([modelInfo, failure(401, "authentication_error", KEY2)]);
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  const launch = () => {
    const child = spawn(process.execPath, ["src/server/main.ts"], { cwd: ROOT, env: { ...process.env, ANTHROPIC_API_KEY: "", UXT_PORT: String(port), UXT_DATA_DIR: join(dir, "data"), UXT_SECRETS_DIR: join(dir, "secrets"), UXT_MODEL_BASE_URL: claude.url } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    return { child, closed: once(child, "close"), output: () => output };
  };
  const base = `http://127.0.0.1:${port}`, bodies: string[] = [];
  const call = async (method: string, path: string, payload?: object) => {
    const response = await fetch(`${base}/api/v1${path}`, { method, headers: { origin: base, "x-uxt-request": "1", ...(payload && { "content-type": "application/json" }) }, ...(payload && { body: JSON.stringify(payload) }) });
    bodies.push(await response.text());
    return response.status;
  };
  const backend = launch();
  let watcher: ReturnType<typeof spawn> | undefined, commandLines = "";
  try {
    await expect.poll(backend.output, { timeout: 15_000 }).toContain("已啟動");
    // 持續記錄後端啟動的子程序命令列；一直執行到被關閉。
    watcher = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `[Console]::Out.WriteLine('watching'); while ($true) { Get-CimInstance Win32_Process -Filter 'ParentProcessId=${backend.child.pid}' | ForEach-Object { [Console]::Out.WriteLine($_.CommandLine) } }`], { stdio: ["ignore", "pipe", "ignore"] });
    watcher.stdout!.setEncoding("utf8").on("data", (chunk) => { commandLines += chunk; });
    await expect.poll(() => commandLines, { timeout: 15_000 }).toContain("watching");

    const second = launch();
    expect((await second.closed)[0]).toBe(1);
    expect(second.output()).toContain("已經在另一個視窗執行");

    // 監看有間隔，所以重複新增帳號，直到確實看到加密用的子程序。
    expect(await call("PUT", "/settings/api-key", { apiKey: KEY })).toBe(200);
    for (let i = 0; i < 6 && (i === 0 || !commandLines.includes("ProtectedData")); i++) expect(await call("POST", "/credentials", { label: `帳號 ${i}`, username: USER, password: PASSWORD })).toBe(201);
    expect(commandLines).toContain("ProtectedData");
    expect(await call("PUT", "/settings/api-key", { apiKey: KEY2 })).toBe(409);
    expect(await call("POST", "/credentials", { label: "x", username: USER, password: PASSWORD, extra: PASSWORD })).toBe(400);
    expect(await call("GET", "/settings")).toBe(200);
    expect(await call("GET", "/credentials")).toBe(200);
  } finally {
    watcher?.kill();
    backend.child.kill(); // Windows 上等於強制結束，不會執行關閉程序
    await backend.closed;
  }
  expect(leaks(bodies.join("\n"))).toEqual([]);
  expect(leaks(backend.output())).toEqual([]);
  expect(leaks(commandLines)).toEqual([]);
  const stored = [...allFiles(join(dir, "data")), ...allFiles(join(dir, "secrets"))];
  expect(stored.length).toBeGreaterThan(1);
  for (const file of stored) expect(leaks(readFileSync(file, "utf8")), file).toEqual([]);

  const again = launch();
  try {
    await expect.poll(again.output, { timeout: 15_000 }).toContain("已啟動");
    expect(await call("GET", "/settings")).toBe(200);
    expect(bodies.at(-1)).toContain("local_store");
  } finally { again.child.kill(); await again.closed; }
}, 90_000);
