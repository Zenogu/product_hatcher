// 測試瀏覽器唯一的對外出口：本機 SOCKS5 轉接。
// 在「解析完網域、真正連線」時檢查，所以轉址、WebSocket、背景請求，以及解析到本機的其他網域都會被擋下。
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { once } from "node:events";
import { connect, createServer, isIP, type AddressInfo, type LookupFunction, type Socket } from "node:net";

/** 操作介面、離線報告與修改版預覽（ADR-0002）。 */
export const PRODUCT_PORTS = [4310, 4311, 4312];

export function isLocalAddress(address: string): boolean {
  let ip = address.toLowerCase();
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(ip), hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (mapped) ip = mapped[1]!;
  else if (hex) ip = `${parseInt(hex[1]!, 16) >> 8}.0.0.0`;
  return /^(127|0)\./.test(ip) || ["::1", "::", "0:0:0:0:0:0:0:1", "0:0:0:0:0:0:0:0"].includes(ip);
}

// 網域有任何一個位址指向本機，就整個拒絕，不挑其他位址連。
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, found) => {
    const list = found as LookupAddress[] | undefined;
    const problem = error ?? (!list?.length || list.some((a) => isLocalAddress(a.address)) ? new Error("blocked") : null);
    if (problem) callback(problem, "", 4);
    else if (options.all) callback(null, list!);
    else callback(null, list![0]!.address, list![0]!.family);
  });
};

function open(host: string, port: number, blocked: ReadonlySet<number>): Socket | null {
  const name = host.toLowerCase().replace(/\.$/, "");
  const target = name === "localhost" || name.endsWith(".localhost") ? "127.0.0.1" : name;
  if (!blocked.has(port)) return connect({ host: target, port });
  if (isIP(target) && isLocalAddress(target)) return null;
  return connect({ host: target, port, lookup: guardedLookup });
}

const GRANTED = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
const REFUSED = Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]);

async function serve(client: Socket, blocked: ReadonlySet<number>): Promise<void> {
  let buffer = Buffer.alloc(0);
  const need = async (n: number) => {
    while (buffer.length < n) {
      const chunk: Buffer | null = client.read();
      if (chunk) buffer = Buffer.concat([buffer, chunk]);
      else if (client.readableEnded || client.destroyed) throw new Error("closed");
      else await Promise.race([once(client, "readable"), once(client, "close")]);
    }
  };
  const take = async (n: number) => { await need(n); const part = buffer.subarray(0, n); buffer = buffer.subarray(n); return part; };

  const methods = (await take(2))[1]!;
  await take(methods);
  client.write(Buffer.from([5, 0]));
  const [, command, , kind] = await take(4);
  const host = kind === 1 ? (await take(4)).join(".")
    : kind === 3 ? (await take((await take(1))[0]!)).toString("latin1")
    : (await take(16)).toString("hex").replace(/(.{4})(?!$)/g, "$1:");
  const port = (await take(2)).readUInt16BE();
  // 統一 IPv6 寫法，0000:…:0001 → ::1。
  const upstream = command === 1 ? open(kind === 4 ? new URL(`http://[${host}]`).hostname.slice(1, -1) : host, port, blocked) : null;
  if (!upstream) return void client.end(REFUSED);
  client.on("close", () => upstream.destroy());
  try { await once(upstream, "connect"); } catch { return void client.end(REFUSED); }
  upstream.on("error", () => client.destroy()).on("close", () => client.destroy());
  client.write(GRANTED);
  if (buffer.length) upstream.write(buffer);
  client.pipe(upstream);
  upstream.pipe(client);
}

export type Gate = { server: string; close(): void };

/** extraPorts 只能增加封鎖的埠。唯一能放行的是一個預覽埠（ADR-0002、ADR-0004）；4310 永遠封鎖。 */
export function blockedPorts(extraPorts: readonly number[] = [], previewPort: number | null = null): Set<number> {
  const blocked = new Set([...PRODUCT_PORTS, ...extraPorts]);
  if (previewPort === 4311 || previewPort === 4312) blocked.delete(previewPort);
  return blocked;
}

export async function startGate(extraPorts: readonly number[] = [], previewPort: number | null = null): Promise<Gate> {
  const blocked = blockedPorts(extraPorts, previewPort), clients = new Set<Socket>();
  const server = createServer((client) => {
    clients.add(client);
    client.on("error", () => client.destroy()).on("close", () => clients.delete(client));
    serve(client, blocked).catch(() => client.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    server: `socks5://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close() { server.close(); for (const client of clients) client.destroy(); },
  };
}
