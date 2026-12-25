// 攔截網頁送出的 /api 請求。請求與回應都依契約檢查，不經過後端。
import type { Page, Route } from "@playwright/test";
import { checked, commonErrors, findEndpoint } from "./contract.ts";

type Reply = { status: number; body?: unknown; /** 圖片端點 */ png?: Buffer; /** 下載檔案的端點 */ file?: string };
/** 鍵是 endpoints.v1.json 的 id。回傳 "offline" 表示後端沒有啟動。 */
export type Handlers = Record<string, (body: never) => Reply | "offline" | Promise<Reply | "offline">>;

export const ok = (body?: unknown, status = 200): Reply => ({ status, body });

export async function mockApi(page: Page, handlers: Handlers) {
  const calls: { id: string; url: string; body: unknown }[] = [], problems: string[] = [];

  async function answer(route: Route) {
    const request = route.request(), url = new URL(request.url());
    const endpoint = findEndpoint(request.method(), url.pathname);
    const handler = endpoint && handlers[endpoint.id];
    if (!handler) { problems.push(`沒有預期的請求：${request.method()} ${url.pathname}`); return route.abort(); }
    const body: unknown = request.postDataJSON();
    if (endpoint.request) checked(endpoint.request, body); else if (body !== null) problems.push(`${endpoint.id} 不應該有內容`);
    if (request.method() !== "GET" && (await request.allHeaders())["x-uxt-request"] !== "1") problems.push(`${endpoint.id} 缺少 X-UXT-Request`);
    calls.push({ id: endpoint.id, url: request.url(), body });

    const reply = await handler(body as never);
    if (reply === "offline") return route.abort("connectionrefused");
    if (reply.png) {
      if (endpoint.response !== "binary") problems.push(`${endpoint.id} 不是圖片端點`);
      return route.fulfill({ status: 200, contentType: "image/png", body: reply.png });
    }
    if (reply.file !== undefined) {
      if (endpoint.response !== "binary") problems.push(`${endpoint.id} 不是下載端點`);
      return route.fulfill({ status: 200, contentType: "application/zip", body: reply.file });
    }
    if (reply.status >= 400) {
      const { error } = checked<{ error: { code: string } }>("error.schema.json", reply.body);
      // not_found 也代表端點還沒有實作，任何路徑都可能發生。
      if (![...endpoint.errors, ...commonErrors, "not_found"].includes(error.code)) problems.push(`${endpoint.id} 不會回 ${error.code}`);
    } else {
      if (reply.status !== endpoint.status) problems.push(`${endpoint.id} 成功時應回 ${endpoint.status}`);
      if (endpoint.response) checked(endpoint.response, reply.body);
    }
    return route.fulfill({ status: reply.status, ...(reply.body !== undefined && { json: reply.body }) });
  }
  await page.route("**/api/v1/**", (route) => answer(route).catch(async (error: Error) => {
    if (page.isClosed()) return;
    problems.push(error.message);
    await route.abort().catch(() => {});
  }));
  return { calls, problems, count: (id: string) => calls.filter((call) => call.id === id).length };
}
