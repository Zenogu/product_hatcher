// 指令：plan 只看費用；run 會呼叫 Claude 並產生費用；grade 讀回人工評分。說明見 docs/ai/evaluation.md。
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { OFFICIAL_URL, printNow } from "../../tests/live/guard.ts";
import { MODEL_IDS, type ModelId } from "../../tests/live/pricing.ts";
import { selectCases, thresholds } from "./cases.ts";
import { planText, summary } from "./report.ts";
import { grade, makePlan, runEvaluation } from "./run.ts";

const USAGE = `用法：
  node evals/tool/cli.ts plan  [--model 型號] [--cases OUT,PER-04] [--runs 次數]   只列出呼叫數與最高費用，不連線
  npm run eval:live -- --model 型號 [--cases ...] [--runs 次數]                    執行評估，會產生費用
  npm run eval:live -- --resume 結果資料夾                                         從中斷的地方接續，會產生費用
  node evals/tool/cli.ts grade 結果資料夾                                          讀回 grading.json 並重新計算，不連線
型號：${MODEL_IDS.join("、")}`;

function modelOf(value: string): ModelId {
  if (!(MODEL_IDS as string[]).includes(value)) throw new Error(`不認得的型號「${value}」；可用的型號：${MODEL_IDS.join("、")}`);
  return value as ModelId;
}

export async function main(args: string[], env: Record<string, string | undefined>, baseURL: string, signal?: AbortSignal): Promise<void> {
  const { values, positionals: [command, folder, ...extra] } = parseArgs({ args, allowPositionals: true, options: { model: { type: "string" }, cases: { type: "string" }, runs: { type: "string" }, resume: { type: "string" } } });
  if (extra.length || !["plan", "run", "grade"].includes(command ?? "") || (command === "grade") !== !!folder) throw new Error(USAGE);
  if (command === "grade") {
    if (Object.keys(values).length) throw new Error(USAGE);
    const dir = resolve(folder!);
    printNow(summary(grade(dir)));
    printNow(`已更新 ${join(dir, "summary.md")}`);
    return;
  }
  const cases = selectCases((values.cases ?? "").split(",").map((x) => x.trim()).filter(Boolean)), runsPerCase = values.runs === undefined ? thresholds.runs_per_model_case : Number(values.runs);
  if (command === "plan") {
    if (values.resume) throw new Error(USAGE);
    printNow(planText(await Promise.all((values.model ? [modelOf(values.model)] : MODEL_IDS).map(async (id) => (await makePlan(id, cases, runsPerCase)).plan))));
    return;
  }
  if (values.resume ? values.model || values.cases || values.runs : !values.model) throw new Error(`沒有執行：新的評估要用 --model 指定型號；接續時只能用 --resume。\n${USAGE}`);
  const outDir = values.resume ? resolve(values.resume) : join(fileURLToPath(new URL("../results/", import.meta.url)), `${new Date().toISOString().replace(/[:.]/g, "-")}-${values.model}`);
  const result = await runEvaluation({ env, baseURL, outDir, ...(values.resume ? {} : { start: { modelId: modelOf(values.model!), cases, runsPerCase } }), ...(signal && { signal }) });
  printNow(`\n結果已存到 ${outDir}\n摘要：summary.md；待人工評分：grading.json（${result.scoring!.metrics.counts.pendingQuestions} 題）`);
  if (result.status !== "completed") {
    printNow(`沒有跑完：${result.stopReason ?? "部分請求沒有取得回覆"}\n接續：npm run eval:live -- --resume "${outDir}"`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  const stop = new AbortController();
  process.once("SIGINT", () => { printNow("收到中止：不再送出新的請求，正在保存……"); stop.abort(); });
  try { await main(process.argv.slice(2), process.env, OFFICIAL_URL, stop.signal); } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
