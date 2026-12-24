import { afterEach, expect, test, vi } from "vitest";
import { ApiFailure, createCredential, deleteCredential, getRun, getSettings, isCancelled, request, setApiKey } from "../../../src/web/api/client.ts";
import { contractError, SETTINGS } from "../../fixtures/web/contract.ts";

const SECRET = "FAKE-SECRET-client-test";
const reply = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(typeof body === "string" ? body : body === undefined ? null : JSON.stringify(body), { status })));
const failure = async (promise: Promise<unknown>) => { const error = await promise.then(() => null, (e: unknown) => e); expect(error).toBeInstanceOf(ApiFailure); return error as ApiFailure; };
const sent = () => vi.mocked(fetch).mock.calls[0]! as [string, RequestInit];
afterEach(() => vi.unstubAllGlobals());

test("讀取成功", async () => {
  reply(200, SETTINGS.saved);
  expect(await getSettings()).toEqual(SETTINGS.saved);
  expect(sent()[0]).toBe("/api/v1/settings");
  expect(sent()[1].headers).toEqual({});
});

test("會改變資料的請求帶標頭；金鑰只在內容，不在網址", async () => {
  reply(200, SETTINGS.saved);
  await setApiKey(SECRET);
  const [url, init] = sent();
  expect(url).not.toContain(SECRET);
  expect(init.headers).toEqual({ "X-UXT-Request": "1", "Content-Type": "application/json" });
  expect(JSON.parse(init.body as string)).toEqual({ apiKey: SECRET });
});

test("204 沒有內容也算成功；沒有內容的請求不帶 Content-Type", async () => {
  reply(204, undefined);
  expect(await deleteCredential("cred_a")).toBeUndefined();
  expect(sent()[1].headers).toEqual({ "X-UXT-Request": "1" });
});

test("契約錯誤保留代碼、文案與可否重試", async () => {
  const { status, body } = contractError("model_unavailable");
  reply(status, body);
  expect(await failure(setApiKey(SECRET))).toMatchObject({ code: "model_unavailable", message: body.error.message, retryable: true, details: [] });
});

test("多個入口頁時附上候選", async () => {
  const { status, body } = contractError("entry_html_required", { entryCandidates: ["a.html", "b/index.html"] });
  reply(status, body);
  expect((await failure(request("POST", "/runs/run_a/sources", { body: {} }))).entryCandidates).toEqual(["a.html", "b/index.html"]);
});

test("找不到資料與端點不存在是兩回事", async () => {
  const { status, body } = contractError("not_found");
  reply(status, body);
  expect(await failure(getRun("run_a"))).toMatchObject({ code: "not_found", retryable: false });
  expect(await failure(createCredential({ label: "a", username: "b", password: SECRET }))).toMatchObject({ code: "unsupported", retryable: false });
});

test.each([["成功但不是 JSON", 200, "<html>"], ["成功但沒有內容", 200, ""], ["錯誤但不是契約格式", 500, "Internal Server Error"], ["錯誤但欄位不對", 400, { message: "x" }]])("%s：不當成成功", async (_name, status, body) => {
  reply(status, body);
  expect(await failure(getSettings())).toMatchObject({ code: "unreadable", retryable: true });
});

test("後端沒有啟動：訊息清楚，且不夾帶送出的內容", async () => {
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { throw new TypeError(`failed ${String(init.body)}`); }));
  const error = await failure(setApiKey(SECRET));
  expect(error).toMatchObject({ code: "offline", retryable: true });
  expect(JSON.stringify([error.message, error.stack, error.cause, { ...error }])).not.toContain(SECRET);
});

test("主動取消不算錯誤", async () => {
  vi.stubGlobal("fetch", (_url: string, { signal }: RequestInit) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason as Error))));
  const controller = new AbortController(), pending = getSettings(controller.signal).catch((e: unknown) => e);
  controller.abort();
  const error = await pending;
  expect(isCancelled(error)).toBe(true);
  expect(error).not.toBeInstanceOf(ApiFailure);
});
