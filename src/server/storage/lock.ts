// 同一個資料夾只允許一個產品程序。
import { once } from "node:events";
import { createServer } from "node:net";
import { sha256 } from "../../shared/derive.ts";

export class StorageLockedError extends Error {
  constructor() { super("資料夾正由另一個本工具程序使用"); this.name = "StorageLockedError"; }
}

/**
 * 用 Windows 具名管道當鎖：同名管道只能有一個程序持有，程序不論怎麼結束，系統都會放開。
 * 因此不會留下過期的鎖，也不必猜 PID 是否還活著。管道不收發任何資料。
 * realDir 必須是真實路徑，同一個資料夾的不同寫法才會得到同一個鎖。
 */
export async function lockFolder(realDir: string): Promise<() => Promise<void>> {
  const server = createServer((socket) => socket.destroy()).unref();
  server.listen({ path: `\\\\.\\pipe\\ux-agent-tester-${sha256(realDir.toLowerCase())}`, exclusive: true });
  try { await once(server, "listening"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") throw new StorageLockedError();
    throw error;
  }
  return () => new Promise((resolve) => server.close(() => resolve()));
}
