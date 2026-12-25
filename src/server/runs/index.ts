// 一輪測試的建立、六位人設依序執行、停止與進度事件。其他模組只能從這裡匯入。
import type { RouteOptions } from "../app.ts";
import { analysisFor } from "../analysis/index.ts";
import { prepFor } from "../prep/index.ts";
import { revisionsFor } from "../revision/index.ts";
import type { Storage } from "../storage/index.ts";
import { createRuns, type Runs, type RunsOptions } from "./service.ts";

export { frame } from "./feed.ts";
export type { Runs } from "./service.ts";

const shared = new WeakMap<Storage, Runs>();

/** 同一個資料夾只有一個，才能保證同時只有一輪測試。 */
export function runsFor(options: RouteOptions, onError?: RunsOptions["onError"]): Runs {
  const { config, storage, secrets, model } = options;
  let runs = shared.get(storage);
  if (!runs) shared.set(storage, runs = createRuns({
    port: config.port, storage, secrets, model, prep: prepFor(options), revisions: revisionsFor(options), analysis: analysisFor(options), ...(onError && { onError }),
  }));
  return runs;
}
