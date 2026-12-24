import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Control } from "./prep-server.ts";

/** 啟動一份獨立的產品；資料只在暫存資料夾，close() 後全部移除。 */
export async function startPrepApp({ realBrowser = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "uxt-prep-"));
  const child = fork(fileURLToPath(new URL("./prep-server.ts", import.meta.url)), realBrowser ? ["--real-browser"] : [], {
    execArgv: [], stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: { ...process.env, UXT_DATA_DIR: join(dir, "data"), UXT_SECRETS_DIR: join(dir, "secrets"), ANTHROPIC_API_KEY: "sk-ant-FAKE-PREP-E2E", UXT_MODEL_BASE_URL: "" },
  });
  const exited = once(child, "exit");
  const [ready] = await Promise.race([once(child, "message"), exited.then(() => { throw new Error("測試用的後端沒有啟動"); })]) as [{ url: string; control: string }];
  const send = async (change: Partial<Control>) => (await (await fetch(ready.control, { method: "POST", body: JSON.stringify(change) })).json()) as { opened: string[]; prompts: number; attempts: number; analyses: number; problems: string[] };
  return {
    url: ready.url,
    /** 後端存檔的資料夾。 */
    data: join(dir, "data"),
    set: send,
    seen: () => send({}),
    async close() { child.disconnect(); await exited; rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); },
  };
}
