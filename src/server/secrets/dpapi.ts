// 以目前 Windows 使用者帳號加解密。內容只走標準輸入與輸出，不出現在命令列、環境變數或錯誤訊息。
import { spawn } from "node:child_process";
import { join } from "node:path";
import { ApiError } from "../errors.ts";

const NOT_DECRYPTABLE = 3;
const script = (method: "Protect" | "Unprotect") => `$ErrorActionPreference='Stop'
try {
  [void][Reflection.Assembly]::LoadWithPartialName('System.Security')
  $in = [Convert]::FromBase64String([Console]::In.ReadToEnd())
  [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${method}($in, $null, 'CurrentUser')))
} catch [Security.Cryptography.CryptographicException] { exit ${NOT_DECRYPTABLE} } catch { exit 1 }`;

function run(method: "Protect" | "Unprotect", input: string): Promise<string | null> {
  // 用固定位置的系統程式，不靠 PATH；子程序也不需要知道 Claude 金鑰。
  const exe = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC_.*|PSModulePath)$/i.test(name)));
  return new Promise((resolve, reject) => {
    const fail = () => reject(new ApiError("storage_failed"));
    const child = spawn(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script(method)], { env, windowsHide: true, timeout: 30_000, stdio: ["pipe", "pipe", "ignore"] });
    let output = "";
    child.stdout.setEncoding("latin1").on("data", (chunk: string) => { output += chunk; });
    child.stdin.on("error", () => {}); // 子程序提早結束時由 close 處理
    child.on("error", fail);
    child.on("close", (code) => {
      if (code === 0 && output) resolve(output);
      else if (code === NOT_DECRYPTABLE) resolve(null);
      else fail();
    });
    child.stdin.end(input);
  });
}

export async function protect(plain: string): Promise<string> {
  const result = await run("Protect", Buffer.from(plain, "utf8").toString("base64"));
  if (!result) throw new ApiError("storage_failed");
  return result;
}

/** 檔案損壞，或由其他 Windows 帳號加密時回 null。 */
export async function unprotect(encrypted: string): Promise<string | null> {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted)) return null;
  const result = await run("Unprotect", encrypted);
  return result && Buffer.from(result, "base64").toString("utf8");
}
