// 匯出測試共用（整合測試與瀏覽器測試）：把契約範例存成真正的測試紀錄，並組出惡意內容仍符合全部規則的資料。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { files, openStorage } from "../../../src/server/storage/index.ts";
import { hashJson, personaSetContentHash, sameActionKey, screenGroupId, stateKeyHash, taskSpecContentHash } from "../../../src/shared/derive.ts";
import { ATTACK, injected } from "../../unit/report/fixtures.ts";

const VALID = new URL("../../../contracts/examples/valid/", import.meta.url);

/** 寫入 data/；without 列出的圖片不寫，images 可換掉圖片內容。 */
export async function seed(dataDir: string, data: any, { without = [], images = {} }: { without?: string[]; images?: Record<string, Buffer> } = {}): Promise<void> {
  const { run, attempts, actions, evidence, analysis } = data, { runId } = run, s = await openStorage(dataDir);
  try {
    await s.write(files.run(runId), run);
    await s.write(files.attempts(runId), attempts);
    if (analysis.status !== "not_started") await s.write(files.analysis(runId), analysis);
    for (const a of actions) await s.append(files.actions(runId), a);
    for (const e of evidence) {
      await s.append(files.evidence(runId), e);
      if (!without.includes(e.evidenceId)) await s.writePng(files.evidenceImage(runId, e.evidenceId), images[e.evidenceId] ?? picture(runId, e.evidenceId));
    }
  } finally { await s.close(); }
}
export function picture(runId: string, evidenceId: string): Buffer {
  const file = new URL(`${runId}/evidence/${evidenceId}.png`, VALID);
  if (!existsSync(file)) throw new Error(`範例沒有圖片 ${evidenceId}`);
  return readFileSync(file);
}

/** 每種外來文字都含會執行的 HTML，並重算雜湊，讓資料本身仍然有效；這樣才測得到匯出而不是被規則先擋下。 */
export function hostile(): any {
  const d = injected(), { personaSet, taskSpecification, project } = d.run.snapshot;
  project.name = "</script><script>window.pwned=1</script>"; // 專案名稱最多 60 字
  for (const e of d.evidence) {
    e.visibleText += `\n${ATTACK}`; // 判定引用的文字必須真的出現在畫面上
    e.stateKeySha256 = stateKeyHash(e);
    e.screenGroupId = screenGroupId(e.stateKeySha256);
  }
  const byId = new Map<string, any>(d.evidence.map((e: any) => [e.evidenceId, e]));
  for (const a of d.actions) {
    const before = byId.get(a.beforeEvidenceId);
    a.sameActionKey = sameActionKey(a, before);
    if (a.click) a.click.screenGroupId = before.screenGroupId;
  }
  personaSet.confirmation.contentSha256 = personaSetContentHash(personaSet);
  taskSpecification.confirmation.contentSha256 = taskSpecContentHash(taskSpecification);
  d.run.snapshotSha256 = hashJson(d.run.snapshot);
  return d;
}

export const dataDirOf = (dir: string) => join(dir, "data");
