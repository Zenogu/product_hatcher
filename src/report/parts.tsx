import { createContext, useContext, useState, type ReactNode } from "react";
import type { ActionEvent } from "../shared/generated/action-event.schema.d.ts";
import type { Evidence } from "../shared/generated/evidence.schema.d.ts";
import { toDisplay } from "../shared/chart-data.ts";
import { RESULT, SEVERITY, type Result } from "./labels.ts";
import type { ReportIndex } from "./model.ts";

export type Detail = { kind: "issue"; id: string } | { kind: "attempt"; id: string };
type ReportContext = { report: ReportIndex; imageUrl: (evidence: Evidence) => string; imageHelp?: string | undefined; open: (detail: Detail) => void };
export const Context = createContext<ReportContext | null>(null);
export const useReport = () => useContext(Context)!;

const ICONS = {
  check: "M4 12l5 5L20 6", cross: "M6 6l12 12M18 6L6 18", lock: "M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3", alert: "M12 3l10 18H2zM12 10v4M12 17.5v.5",
  pause: "M9 6v12M15 6v12", dash: "M6 12h12", info: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 7.5v.5", spin: "M12 3a9 9 0 1 0 9 9",
};
export type IconName = keyof typeof ICONS;
export const Icon = ({ name }: { name: IconName }) => <svg viewBox="0 0 24 24" aria-hidden="true" className={name === "spin" ? "sp" : undefined}><path d={ICONS[name]} /></svg>;

const RESULT_STYLE: Record<Result, [string, IconName]> = {
  completed: ["ok", "check"], not_completed: ["or", "cross"], blocked_precondition: ["wa", "lock"], execution_error: ["ba", "alert"], interrupted: ["dg", "pause"], not_run: ["ln", "dash"],
};
export const ResultTag = ({ result }: { result: Result }) => <span className={`tag ${RESULT_STYLE[result][0]}`}><Icon name={RESULT_STYLE[result][1]} />{RESULT[result]}</span>;
export const SeverityTag = ({ severity }: { severity: keyof typeof SEVERITY }) => <span className={`tag ${{ blocker: "ba", major: "or", minor: "ln" }[severity]}`}>{SEVERITY[severity]}</span>;
export const DashedTag = ({ children }: { children: ReactNode }) => <span className="tag da">{children}</span>;

export const Note = ({ tone = "", icon, title, children }: { tone?: "" | "wa" | "ba"; icon: IconName; title: string; children?: ReactNode }) => (
  <div className={`note ${tone}`}><Icon name={icon} /><div><h2>{title}</h2>{children}</div></div>
);

export const localTime = (utc: string | null) =>
  utc ? new Date(utc).toLocaleString("zh-TW", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) : "沒有紀錄";

type Point = { x: number; y: number };
/** 視窗座標換成顯示位置的百分比；不取整數，放大縮小都不會偏移。 */
export function at(point: Point, viewport: { width: number; height: number }) {
  const { x, y } = toDisplay(point, viewport, { width: 100, height: 100 });
  return { left: `${x}%`, top: `${y}%` };
}
export const ClickMark = ({ point, viewport }: { point: Point; viewport: { width: number; height: number } }) => (
  <span className="mk" data-mark="click" style={at(point, viewport)}><Icon name="cross" /></span>
);

/** 一張證據截圖。讀不到圖片時只說明原因，不畫任何標記。 */
export function Shot({ evidence, alt, dim = false, children }: { evidence: Evidence | undefined; alt: string; dim?: boolean; children?: ReactNode }) {
  return evidence ? <Loaded key={evidence.evidenceId} evidence={evidence} alt={alt} dim={dim}>{children}</Loaded> : <Unreadable />;
}
function Loaded({ evidence, alt, dim, children }: { evidence: Evidence; alt: string; dim: boolean; children?: ReactNode }) {
  const { imageUrl } = useReport();
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  if (state === "failed") return <Unreadable />;
  return (
    <figure className={`shot${dim ? " dim" : ""}`} data-evidence={evidence.evidenceId} style={{ aspectRatio: `${evidence.viewport.width} / ${evidence.viewport.height}` }}>
      <img src={imageUrl(evidence)} alt={alt} onLoad={() => setState("ready")} onError={() => setState("failed")} />
      {state === "ready" && children}
    </figure>
  );
}
function Unreadable() {
  const { imageHelp } = useReport();
  return <div className="unreadable" role="status"><b>畫面證據無法讀取</b>{imageHelp && <span>{imageHelp}</span>}</div>;
}

/** 某一步的操作前或操作後畫面；只有操作前的畫面會標出點擊位置。 */
export function StepShot({ action, side }: { action: ActionEvent; side: "before" | "after" }) {
  const { report } = useReport();
  if (side === "after" && !action.afterEvidenceId) return <div className="unreadable"><b>沒有操作後畫面</b></div>;
  const evidence = report.evidenceById.get(side === "before" ? action.beforeEvidenceId : action.afterEvidenceId!);
  const click = side === "before" && action.dispatched && action.click?.screenGroupId === evidence?.screenGroupId ? action.click : null;
  return (
    <Shot evidence={evidence} alt={`${side === "before" ? "操作前" : "操作後"}的畫面${click ? "，× 是點擊位置" : ""}`}>
      {click && <ClickMark point={click.point} viewport={click.viewport} />}
    </Shot>
  );
}
