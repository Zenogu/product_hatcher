// 後端測試共用：暫存資料夾、契約範例，以及只在本機的假 Claude 伺服器。
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

export const ROOT = new URL("../../../", import.meta.url);
export const example = (path: string) => JSON.parse(readFileSync(new URL(`contracts/examples/valid/${path}`, ROOT), "utf8"));

export function tempDir(finished: typeof onTestFinished = onTestFinished): string {
  const dir = mkdtempSync(join(tmpdir(), "uxt-server-"));
  finished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

export type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: any };
type Handler = (response: ServerResponse, seen: Seen) => void;

/** 依序使用 handlers，用完後重複最後一個。 */
export async function fakeClaude(handlers: Handler[], finished: typeof onTestFinished = onTestFinished) {
  const requests: Seen[] = [];
  const server = createServer(async (request, response) => {
    let text = "";
    request.setEncoding("utf8"); // 中文字可能被切在兩個封包之間，要由串流統一解碼。
    for await (const chunk of request) text += chunk;
    const seen = { method: request.method!, url: request.url!, headers: request.headers, body: text ? JSON.parse(text) : null };
    requests.push(seen);
    handlers[Math.min(requests.length, handlers.length) - 1]!(response, seen);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  finished(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

export const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Handler => (response) => {
  response.writeHead(status, { "content-type": "application/json", "request-id": "req_fake", ...headers }).end(typeof body === "string" ? body : JSON.stringify(body));
};
export const message = (stop_reason: string, content: unknown[] = [{ type: "text", text: "ok" }]) =>
  reply(200, { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-6", content, stop_reason, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } });
/** 重試間隔縮到最短，測試不用等。 */
export const failure = (status: number, type: string, text = "x", headers: Record<string, string> = {}, error_code?: string) =>
  reply(status, { type: "error", error: { type, message: text, ...(error_code && { details: { error_code } }) }, request_id: "req_fake" }, { "retry-after-ms": "2", ...headers });
export const modelInfo = reply(200, { id: "claude-opus-5-6", type: "model", display_name: "x", created_at: "2026-01-01T00:00:00Z" });
