// 離線報告的進入點。資料放在同一個 HTML 的 <script type="application/json" id="report-data">，
// 圖片以 resourcePath 的相對路徑讀取（ADR-0004），沒有任何對外連線。
import { createRoot } from "react-dom/client";
import type { RunExport } from "../shared/generated/run-export.schema.d.ts";
import { Report } from "./index.ts";
import "./offline.css";

function load(): RunExport | string {
  const source = document.getElementById("report-data")?.textContent;
  if (!source) return "這個檔案裡沒有報告資料，內容尚未開放。";
  try { return JSON.parse(source) as RunExport; } catch { return "報告資料無法讀取，檔案可能不完整。請重新匯出。"; }
}

const root = document.getElementById("report");
if (root) {
  const data = load();
  createRoot(root).render(typeof data === "string" ? <p>{data}</p>
    : <Report data={data} imageUrl={(e) => e.resourcePath} imageHelp="請先把下載的 ZIP 完整解壓縮，再開啟 report.html。" />);
}
