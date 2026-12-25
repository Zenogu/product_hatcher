import type { ReactNode } from "react";
import { Icon } from "./icon.tsx";

const ICONS = { info: "info", ok: "check", warn: "warning", bad: "warning" } as const;

type NoticeProps = {
  tone?: keyof typeof ICONS;
  title: string;
  /** 畫面更新後才出現的提示要設定，讀屏軟體才會念出來：alert 立即，status 等目前內容念完。 */
  live?: "alert" | "status";
  children?: ReactNode;
};
export const Notice = ({ tone = "info", title, live, children }: NoticeProps) => (
  <div className={`notice ${tone}`} role={live}><Icon name={ICONS[tone]} /><div><h3>{title}</h3>{children}</div></div>
);
