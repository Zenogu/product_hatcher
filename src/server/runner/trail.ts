// 一個任務的操作與證據。以已存檔的內容為準：判定與計數不會用到沒有保存的畫面。
import { progressSteps, replayProgress } from "../../shared/derive.ts";
import type { ActionEvent } from "../../shared/generated/action-event.schema.d.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { Recorder } from "../browser/index.ts";

type Phase = Evidence["phase"];
const LAST_SCREENS = 3;

export function createTrail(output: Recorder) {
  const evidence = new Map<string, Evidence>(), actions: ActionEvent[] = [];
  /** 已寫入 in_progress、還沒有最終結果的操作。 */
  let open: ActionEvent | null = null, first: { evidenceId: string; png: Buffer } | null = null, recent: { evidenceId: string; png: Buffer }[] = [];
  const list = (phase: Phase) => actions.filter((a) => a.phase === phase);
  return {
    /** phase 為 preparation 時，把起始頁也記為準備階段：登入前的畫面不是任務的一部分。 */
    recorder: (phase: Phase): Recorder => ({
      async evidence(item, png, observation) {
        const saved = { ...item, phase };
        await output.evidence(saved, png, observation);
        evidence.set(saved.evidenceId, saved);
        if (phase !== "task") return;
        const shot = { evidenceId: saved.evidenceId, png };
        first ??= shot;
        recent = [...recent, shot].slice(-LAST_SCREENS);
      },
      async action(action) {
        await output.action(action);
        if (action.status === "in_progress") { open = structuredClone(action); return; }
        open = null;
        actions.push(structuredClone(action));
      },
    }),
    /** 已送出、但沒能寫下結果的操作補記為不明；它確實發生過，仍要計次。存不進去時只留在記憶體。 */
    async settle(): Promise<void> {
      if (!open) return;
      const unknown = {
        ...open, status: "unknown", settled: false, stateChanged: null, urlAfter: null, afterEvidenceId: null, endedAt: new Date().toISOString(),
        error: { code: "browser_error", message: "操作已送出，但沒有取得完整結果。" },
      } as ActionEvent;
      open = null;
      Object.assign(unknown, replayProgress(progressSteps([...list(unknown.phase), unknown], evidence as ReadonlyMap<string | null, Evidence>)).at(-1));
      actions.push(unknown);
      await output.action(unknown).catch(() => {});
    },
    actions: list,
    evidence: (phase: Phase) => [...evidence.values()].filter((e) => e.phase === phase),
    evidenceById: evidence as ReadonlyMap<string | null, Evidence>,
    /** 交給判定步驟的截圖：起始與最後三張。 */
    screenshots: () => (first && !recent.some((s) => s.evidenceId === first!.evidenceId) ? [first, ...recent] : recent),
  };
}
export type Trail = ReturnType<typeof createTrail>;
