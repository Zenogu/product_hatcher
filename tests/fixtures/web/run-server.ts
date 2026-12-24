// 測試專用的小型伺服器：真的會斷線的進度事件連線。使用系統分配的埠。
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { contractError, RUN_EVENTS, runViewAt } from "./contract.ts";

export async function startRunServer(script: string) {
  const streams = new Set<ServerResponse>();
  const seen = { reads: 0, connections: [] as { after: string | null; lastEventId: string | null }[] };
  /** latest：已經存檔的最後一筆。skip：故意漏送的序號，只漏一次。 */
  const state = { latest: 0, mode: "ok" as "ok" | "error" | "missing", skip: 0 };
  const write = (stream: ServerResponse, seq: number) => {
    if (seq === state.skip) { state.skip = 0; return; }
    const event = RUN_EVENTS[seq - 1]!;
    stream.write(`id: ${seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };

  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://local");
    const json = (status: number, body: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/") return response.writeHead(200, { "content-type": "text/html" }).end('<!doctype html><link rel="icon" href="data:,"><script src="/test.js"></script>');
    if (url.pathname === "/test.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(script);
    if (state.mode !== "ok") { const { status, body } = contractError(state.mode === "error" ? "internal_error" : "not_found"); return json(status, body); }
    if (!url.pathname.endsWith("/events")) { seen.reads++; return json(200, runViewAt(state.latest)); }
    const after = url.searchParams.get("after"), lastEventId = (request.headers["last-event-id"] as string | undefined) ?? null;
    seen.connections.push({ after, lastEventId });
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.write("retry: 100\n\n");
    for (let seq = Number(lastEventId ?? after) + 1; seq <= state.latest; seq++) write(response, seq);
    streams.add(response);
    response.on("close", () => streams.delete(response));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, seen, state,
    openStreams: () => streams.size,
    /** 新增事件到第 seq 筆；online 為 false 表示斷線期間發生。 */
    advance(seq: number) { while (state.latest < seq) { state.latest++; for (const stream of streams) write(stream, state.latest); } },
    drop() { for (const stream of streams) stream.socket?.destroy(); streams.clear(); },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
