import { files, type Storage } from "../storage/index.ts";
import type { Recorder } from "./task.ts";

/** 把證據與操作存進本機資料夾。截圖與觀察先存好，才寫引用它們的紀錄。 */
export const storageRecorder = (storage: Pick<Storage, "append" | "write" | "writePng">, runId: string): Recorder => ({
  async evidence(evidence, screenshot, observation) {
    await storage.writePng(files.evidenceImage(runId, evidence.evidenceId), screenshot);
    await storage.write(files.observation(runId, evidence.evidenceId), observation);
    await storage.append(files.evidence(runId), evidence);
  },
  action: (action) => storage.append(files.actions(runId), action),
});
