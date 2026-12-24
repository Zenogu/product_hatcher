import type { ReactNode } from "react";
import type { Outcome, ScheduleStatus, Severity } from "../../shared/generated/common.schema.d.ts";
import { Icon, type IconName } from "./icon.tsx";

type Tone = "plain" | "ok" | "orange" | "warn" | "bad" | "draft" | "interrupted" | "outline" | "active";

export const Tag = ({ tone = "plain", icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) => (
  <span className={`tag ${tone}`}>{icon && <Icon name={icon} />}{children}</span>
);

/** 契約的狀態值對應的文字與樣式，依 docs/ux/visual-spec.md「狀態標籤」。finished 要改看結果。 */
const STATUS: Record<Outcome | Exclude<ScheduleStatus, "finished"> | Severity, { text: string; tone: Tone; icon?: IconName }> = {
  completed: { text: "完成", tone: "ok", icon: "check" },
  not_completed: { text: "未完成", tone: "orange", icon: "cross" },
  blocked_precondition: { text: "條件不足", tone: "warn", icon: "lock" },
  execution_error: { text: "執行錯誤", tone: "bad", icon: "warning" },
  interrupted: { text: "中斷", tone: "interrupted", icon: "pause" },
  not_run: { text: "未執行", tone: "outline", icon: "dash" },
  running: { text: "測試中", tone: "active", icon: "spinner" },
  pending: { text: "等待中", tone: "plain", icon: "clock" },
  blocker: { text: "阻斷", tone: "bad" },
  major: { text: "重大阻礙", tone: "orange" },
  minor: { text: "輕微困擾", tone: "outline" },
};

export function StatusTag({ status }: { status: keyof typeof STATUS }) {
  const { text, ...look } = STATUS[status];
  return <Tag {...look}>{text}</Tag>;
}
