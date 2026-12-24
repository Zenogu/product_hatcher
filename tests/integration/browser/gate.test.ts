// 對外出口：直接以 SOCKS5 連線檢查，不需要啟動瀏覽器。
import { once } from "node:events";
import { connect } from "node:net";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startGate, type Gate } from "../../../src/server/browser/gate.ts";
import { serve } from "./support.ts";

let site: Awaited<ReturnType<typeof serve>>, open: Gate, blocked: Gate;
beforeAll(async () => {
  site = await serve((_, res) => res.end("hello"));
  [open, blocked] = await Promise.all([startGate(), startGate([site.port])]);
});
afterAll(async () => { open.close(); blocked.close(); await site.close(); });

const name = (host: string) => Buffer.concat([Buffer.from([3, host.length]), Buffer.from(host)]);
const v4 = (...bytes: number[]) => Buffer.from([1, ...bytes]);
const v6 = (hex: string) => Buffer.concat([Buffer.from([4]), Buffer.from(hex.padStart(32, "0"), "hex")]);
async function request(gate: Gate, address: Buffer, port: number): Promise<string> {
  const socket = connect(Number(new URL(gate.server).port), "127.0.0.1"), chunks: Buffer[] = [];
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  socket.on("data", (c) => chunks.push(Buffer.from(c))).on("error", () => {});
  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 5, 1, 0]), address, portBytes, Buffer.from("GET / HTTP/1.0\r\n\r\n")]));
  await once(socket, "close");
  const reply = Buffer.concat(chunks);
  return reply[3] === 0 ? reply.subarray(12).toString() : "refused";
}

test("一般本機網站可以連", async () => {
  expect(await request(open, v4(127, 0, 0, 1), site.port)).toContain("hello");
  expect(await request(open, name("localhost"), site.port)).toContain("hello");
});

test.for<[string, Buffer]>([
  ["127.0.0.1", v4(127, 0, 0, 1)], ["127.1.2.3", v4(127, 1, 2, 3)], ["0.0.0.0", v4(0, 0, 0, 0)], ["::1", v6("1")], ["::ffff:127.0.0.1", v6("ffff7f000001")],
  ["localhost", name("localhost")], ["LOCALHOST.", name("LOCALHOST.")], ["app.localhost", name("app.localhost")],
])("封鎖的埠：%s 連不到", async ([, address]) => { expect(await request(blocked, address, site.port)).toBe("refused"); });

test("本產品的埠預設就封鎖", async () => {
  for (const port of [4310, 4311, 4312]) expect(await request(open, v4(127, 0, 0, 1), port)).toBe("refused");
});
