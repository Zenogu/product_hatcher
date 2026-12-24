// 載入 prompts/manifest.json，並核對每份提示的雜湊，確保紀錄的提示版本就是實際送出的內容。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validator } from "../../shared/contracts.ts";
import { sha256 } from "../../shared/derive.ts";
import type { PromptId } from "../../shared/generated/common.schema.d.ts";

/** promptVersion 與 sha256 直接寫入 Run 快照的 modelStep。 */
export type Prompt = { promptId: PromptId; promptVersion: string; sha256: string; text: string };

const PROMPTS = fileURLToPath(new URL("../../../prompts/", import.meta.url));

export function loadPrompts(dir = PROMPTS): ReadonlyMap<PromptId, Prompt> {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { prompts: { id: PromptId; version: string; file: string; sha256: string }[] };
  return new Map(manifest.prompts.map((entry) => {
    const promptVersion = `${entry.id}-${entry.version}`;
    if (!validator("common.schema.json#/$defs/promptVersion")(promptVersion) || !/^[\w.-]+\.md$/.test(entry.file)) throw new Error(`提示清單的項目不正確：${entry.id}`);
    const data = readFileSync(join(dir, entry.file));
    if (sha256(data) !== entry.sha256) throw new Error(`提示檔案與清單記錄的雜湊不符：${entry.file}`);
    return [entry.id, { promptId: entry.id, promptVersion, sha256: entry.sha256, text: data.toString("utf8") }];
  }));
}
