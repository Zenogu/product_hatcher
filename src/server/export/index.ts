// 匯出一輪測試的 JSON 與離線 ZIP（ADR-0004）。先完成全部檢查才產生內容；任何一項不符就回 export_failed 並說明。
import { validator } from "../../shared/contracts.ts";
import type { Evidence } from "../../shared/generated/evidence.schema.d.ts";
import type { RunExport } from "../../shared/generated/run-export.schema.d.ts";
import { buildReport } from "../analysis/index.ts";
import type { Config } from "../config.ts";
import { ApiError } from "../errors.ts";
import type { Secrets } from "../secrets/index.ts";
import { files, StorageDataError, type Storage } from "../storage/index.ts";
import { readBundle, reportHtml, zip, type Bundle } from "./package.ts";
import { localPathFinder, scan, type Problem } from "./scan.ts";

type Services = {
  storage: Storage;
  secrets: Pick<Secrets, "redactor" | "listCredentials" | "login">;
  config: Pick<Config, "dataDir" | "secretsDir">;
  /** 建置好的離線報告程式；只有測試會改。 */
  bundleDir?: URL;
};
type Checked = { json: string; exportedAt: Date; images: Map<string, Buffer> };

// 跨檔規則直接用契約的那一份，不另外移植，避免兩邊不同。
type Collector = { errors: { rule: string; message: string }[] };
const rules = await import(new URL("../../../contracts/scripts/rules.mjs", import.meta.url).href) as {
  collector(): Collector;
  bundleRules(report: RunExport, collector: Collector, read: (path: string) => Buffer | null): void;
};
const isExport = validator<RunExport>("run-export.schema.json");
const BUNDLE = new URL("../../../dist/report/", import.meta.url);

const refuse = (problems: Problem[], cause?: unknown) => new ApiError("export_failed", { details: problems.slice(0, 50), cause });
const because = (message: string, cause?: unknown) => refuse([{ path: "", message }], cause);

async function redactor({ secrets }: Services): Promise<(text: string) => string> {
  try {
    for (const { credentialRef, label } of await secrets.listCredentials()) {
      if (!await secrets.login(credentialRef)) throw because(`測試帳號「${label}」無法解密，不能確認報告裡沒有它。請到設定移除這個帳號，再匯出一次。`);
    }
    return await secrets.redactor();
  } catch (error) {
    throw error instanceof ApiError && error.code === "export_failed" ? error : because("無法讀取本機保存的金鑰與測試帳號，不能確認報告裡沒有它們，所以沒有匯出。請再試一次。", error);
  }
}

/** 圖片檔名只能由證據代號組成，解壓縮後在 Windows 才一定能用；大小寫不同也不可撞名。 */
function nameProblems(evidence: Evidence[]): Problem[] {
  const used = new Set<string>();
  return evidence.flatMap(({ evidenceId, resourcePath }, i) => {
    const name = resourcePath.toLowerCase(), bad = resourcePath !== `evidence/${evidenceId}.png` || used.has(name);
    used.add(name);
    return bad ? [{ path: `/evidence/${i}/resourcePath`, message: `${evidenceId} 的圖片檔名不正確或重複。` }] : [];
  });
}

async function check(services: Services, runId: string): Promise<Checked> {
  const { storage, config } = services, report = await buildReport(storage, runId);
  if (!isExport(report)) throw refuse((isExport.errors ?? []).map((e) => ({ path: e.instancePath, message: "保存的紀錄不符合報告格式。" })));
  const names = nameProblems(report.evidence);
  if (names.length) throw refuse(names);

  const images = new Map<string, Buffer>();
  for (const { evidenceId, resourcePath } of report.evidence) {
    const image = await storage.readPng(files.evidenceImage(runId, evidenceId));
    if (image) images.set(resourcePath, image);
  }
  const collector = rules.collector();
  // 不到 24 位元組的檔案連圖片尺寸都沒有，視為不存在。
  rules.bundleRules(report, collector, (path) => { const image = images.get(path); return image && image.length >= 24 ? image : null; });
  const found = scan(report, await redactor(services), localPathFinder([config.dataDir, config.secretsDir]));
  // R16 只說「有」，不說在哪裡；掃描已指出位置時不重複。
  const broken = collector.errors.filter((e) => e.rule !== "R16" || !found.length).map((e) => ({ path: "", message: `紀錄核對不符（${e.rule}）：${e.message}。` }));
  if (found.length || broken.length) throw refuse([...found, ...broken]);
  return { json: JSON.stringify(report), exportedAt: new Date(report.exportedAt), images };
}

/** 使用者看得懂的原因放在 details；契約只允許匯出回這三種錯誤。 */
async function explained<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (error) {
    if (error instanceof ApiError && ["not_found", "run_not_finished", "export_failed"].includes(error.code)) throw error;
    throw because(error instanceof StorageDataError ? "這一輪保存的紀錄損壞，沒有匯出。" : "讀取或核對這一輪的紀錄時發生問題，沒有匯出。", error);
  }
}

export const exportJson = (services: Services, runId: string): Promise<{ fileName: string; json: string }> =>
  explained(async () => ({ fileName: `${runId}.json`, json: (await check(services, runId)).json }));

export const exportZip = (services: Services, runId: string): Promise<{ fileName: string; chunks: Uint8Array[] }> => explained(async () => {
  const { json, exportedAt, images } = await check(services, runId);
  let bundle: Bundle;
  try { bundle = await readBundle(services.bundleDir ?? BUNDLE); } catch (error) { throw because("找不到離線報告的程式檔。請先執行 npm run build，再匯出一次。", error); }
  const text = (value: string) => new TextEncoder().encode(value);
  return { fileName: `${runId}.zip`, chunks: zip([["report.html", text(reportHtml(json, bundle))], ["run.json", text(json)], ...images], exportedAt) };
});
