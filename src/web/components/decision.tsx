import { useId, type ReactNode } from "react";

type DecisionProps = {
  /** 欄位有誤時改用「等你修正」等文字，並停用主要按鈕寫出原因。 */
  label?: "等你決定" | "等你修正" | "等你填寫" | "等你選擇";
  title: string;
  children?: ReactNode;
  /** 一個主要按鈕，最多再加一個次要按鈕；主要按鈕放最後。 */
  actions: ReactNode;
};

/** 右側欄的確認卡。每個畫面最多一張。 */
export function DecisionCard({ label = "等你決定", title, children, actions }: DecisionProps) {
  const id = useId();
  return (
    <section className="decision" aria-labelledby={`${id}-label ${id}-title`}>
      <div className="decision-label" id={`${id}-label`}>{label}</div>
      <h2 id={`${id}-title`}>{title}</h2>
      {children}
      <div className="row end">{actions}</div>
    </section>
  );
}

/** 不需要決定時的一般說明卡。 */
export const QuietCard = ({ title, children }: { title: string; children: ReactNode }) => <section className="quiet"><h3>{title}</h3>{children}</section>;
