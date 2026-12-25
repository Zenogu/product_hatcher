// 測試頁伺服器（本機臨時埠）、PNG 讀取，以及只查自己啟動的 Chromium 程序。
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { promisify } from "node:util";
import { inflateSync } from "node:zlib";
import { expect, onTestFinished, vi } from "vitest";

export async function serve(handler: RequestListener, host = "127.0.0.1") {
  const server = createServer(handler), sockets = new Set<Socket>();
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  server.listen(0, host);
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { port, origin: `http://127.0.0.1:${port}`, async close() { server.close(); for (const s of sockets) s.destroy(); await once(server, "close"); } };
}

/** 同時最多 size 個瀏覽器；一個測試要兩個工作階段時一次取兩個名額。 */
export function limiter(size: number) {
  let free = size;
  const waiting: { need: number; go: () => void }[] = [];
  const pump = () => { while (waiting[0] && waiting[0].need <= free) { const next = waiting.shift()!; free -= next.need; next.go(); } };
  return async <T>(need: number, work: () => Promise<T>): Promise<T> => {
    await new Promise<void>((go) => { waiting.push({ need, go }); pump(); });
    try { return await work(); } finally { free += need; pump(); }
  };
}

export function decodePng(png: Buffer) {
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20), channels = png[25] === 6 ? 4 : 3;
  if (png[24] !== 8 || ![2, 6].includes(png[25]!)) throw new Error("不支援的 PNG");
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length;) { const size = png.readUInt32BE(at); if (png.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + size)); at += size + 12; }
  const data = inflateSync(Buffer.concat(parts)), stride = width * channels, out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < stride; x++) {
    const type = data[y * (stride + 1)], value = data[y * (stride + 1) + 1 + x]!;
    const a = x >= channels ? out[y * stride + x - channels]! : 0, b = y ? out[(y - 1) * stride + x]! : 0, c = x >= channels && y ? out[(y - 1) * stride + x - channels]! : 0;
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    out[y * stride + x] = value + (type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : type === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0);
  }
  return { width, height, at: (x: number, y: number) => [...out.subarray(y * stride + x * channels, y * stride + x * channels + 3)] as [number, number, number] };
}
/** 截圖中某個顏色的範圍。 */
export function colorBox(png: ReturnType<typeof decodePng>, [r, g, b]: [number, number, number]) {
  let left = Infinity, top = Infinity, right = -1, bottom = -1;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) {
    const p = png.at(x, y);
    if (p[0] === r && p[1] === g && p[2] === b) { left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1); }
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** 這個測試程序底下還活著的 Chromium（含子程序；Windows 會短暫列出已結束的程序，所以另外確認）；不看也不動其他人的程序。 */
export async function ownBrowsers(): Promise<{ pid: number; type: string }[]> {
  const { stdout } = await promisify(execFile)("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $(if ($_.CommandLine -match '--type=([a-z-]+)') { $Matches[1] } else { 'browser' })\" }"], { windowsHide: true, maxBuffer: 1e7 });
  const all = stdout.trim().split(/\r?\n/).map((l) => l.split(" ")).map(([pid, parent, name, type = ""]) => ({ pid: Number(pid), parent: Number(parent), name, type }));
  const mine = new Set([process.pid]);
  for (let size = 0; size !== mine.size;) { size = mine.size; for (const p of all) if (mine.has(p.parent)) mine.add(p.pid); }
  return all.filter((p) => mine.has(p.pid) && p.name === "chrome.exe" && alive(p.pid)).map(({ pid, type }) => ({ pid, type }));
}
/** 關閉後，漏掉的子程序會因為主程序不在而自己結束；電腦忙碌時實測超過 20 秒，所以多等一會。一直留著才算失敗。 */
export const noBrowsersLeft = () => vi.waitFor(async () => expect(await ownBrowsers(), "殘留的 Chromium 程序").toEqual([]), { timeout: 90_000, interval: 1000 });
export const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const { browserTurn }: { browserTurn: (kind: string) => Promise<() => void | Promise<void>> } = await import(new URL("../../../scripts/browser-turn.mjs", import.meta.url).href);
/** 4311、4312 是固定埠：整台電腦同時只能有一個測試使用，其他的排隊。測試結束後自動交還；等候時間算在測試的時限內。 */
export async function previewPortsTurn(): Promise<void> { onTestFinished(await browserTurn("preview-ports")); }
