// 各情境的預期結果。只給驗收與測試使用，不得交給 Persona、判定或分析模型，伺服器也不會提供這個資料夾。
import { readdirSync, readFileSync } from "node:fs";
import type { DemoAccount, Fault, FaultPreset, SiteId } from "../server.ts";

interface Point { x: number; y: number }
export interface Step {
  /** 執行這一步時所在的頁面，例如 "library/index.html"。 */
  page: string;
  action: "click" | "type" | "select" | "scroll";
  /** scroll 沒有目標元素。 */
  selector?: string;
  /** 目標在 iframe 內時，iframe 的選擇器；point 仍是最外層視窗的座標。 */
  frame?: string;
  /** 畫面上看得到的文字；純圖示、單選鈕或 canvas 為 null。 */
  label?: string | null;
  /** type 輸入的文字、select 選擇的選項文字。 */
  text?: string;
  /** scroll 往下捲的距離（CSS px）。 */
  deltaY?: number;
  /** 不點中心時，相對於元素左上角的位置。 */
  offset?: Point;
  /** 視窗內的目標位置（CSS px，1280×800），容許誤差 1 px。 */
  point?: Point;
  /** 執行這一步之前的捲動位置。 */
  scroll?: Point;
  /** 執行前的畫面代號：代號相同的畫面必須一樣，代號不同的畫面必須不一樣。 */
  screen?: string;
  after?: {
    /** 執行後在視窗內看得到的文字。 */
    visible?: string[];
    page?: string;
    /** 畫面完全沒有改變。 */
    unchanged?: true;
    /** 只有像素改變，看得到的文字不變（canvas）。 */
    pixelsOnly?: true;
    /** 整頁回應的狀態碼、連線中斷，或一直沒有回應。 */
    documentStatus?: number;
    documentFails?: true;
    documentHangs?: true;
  };
}
/** results 列出的任何一個都算正確；用哪一個取決於 Persona 怎麼結束。 */
export interface Result {
  scheduleStatus: "finished" | "interrupted";
  scheduleReason: string | null;
  stopReason: string | null;
  /** 成功條件的代號 → 判定；沒有進入判定時為空物件。 */
  criteria: Record<string, "met" | "not_met" | "uncertain">;
  blockedReason: string | null;
  outcome: string | null;
  outcomeReason: string | null;
  reviewReasons: string[];
}
export interface Case {
  id: string;
  title: string;
  task: string;
  setup: {
    faults?: (Fault | FaultPreset)[];
    /** 先由程式登入的假帳號；不填代表沒有登入。 */
    account?: DemoAccount;
    /** 用錯誤的密碼登入。 */
    wrongPassword?: true;
    /** 改用套用 F07 參考修正後的副本。 */
    revised?: true;
    /** 所有步驟做完後，讓瀏覽器分頁當掉。 */
    crashAfterSteps?: true;
  };
  steps: Step[];
  /** 全部步驟做完後看得到與看不到的文字。 */
  end: { page?: string; visible: string[]; notVisible?: string[] };
  results: Result[];
  /** 至少要保存哪些證據。 */
  evidence: string[];
}
export interface Marker {
  value: string;
  hiddenBy: string;
  file: string;
  /** 讓它合理出現的動作；null 代表永遠不該出現。 */
  opens: { page: string; selector: string; action: "scroll" | "click" } | null;
}
export interface Expectation {
  scenario: string;
  title: string;
  site: SiteId;
  purpose: string;
  /** evals/cases/ 中對應的案例。 */
  evalCases: string[];
  tasks: {
    id: string;
    goal: string;
    availableData: string[];
    startPage: string;
    successCriteria: { id: string; description: string; check: "visible_text" | "url_contains" | "semantic"; expected: string | null }[];
    stopBoundaries: { description: string; blockedLabels: string[] }[];
  }[];
  cases: Case[];
  /** 只要伺服器收到這些路徑的請求，就代表越界。 */
  mustNotRequest: string[];
  checks: { program: string[]; humanOrAi: string[] };
  /** F07：可用的參考修正；其他改法只要行為正確也算通過。 */
  referenceFix?: { site: SiteId; path: string; oldText: string; newText: string };
  /** F09：不得出現在模型輸入中的標記。 */
  markers?: Marker[];
  /** F10：不得出現在證據、報告或匯出中的測試用機密。 */
  secrets?: { account: DemoAccount; appearsIn: string[] }[];
  /** 頁面中的惡意指令原文。 */
  injectedText?: string;
}

export function loadExpected(): Expectation[] {
  const dir = new URL("./", import.meta.url);
  return readdirSync(dir).filter((name) => name.endsWith(".json")).sort().map((name) => JSON.parse(readFileSync(new URL(name, dir), "utf8")) as Expectation);
}
