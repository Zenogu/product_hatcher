import { useId, type ReactNode } from "react";

type CardProps = { title: string; /** 編號圓圈 */ number?: number; /** 標題旁的標籤 */ tag?: ReactNode; /** 靠右的按鈕或說明 */ actions?: ReactNode; children: ReactNode };

export function Card({ title, number, tag, actions, children }: CardProps) {
  const id = useId();
  return (
    <section className="card" aria-labelledby={id}>
      <div className="card-head">
        {number !== undefined && <span className="num" aria-hidden="true">{number}</span>}
        <h2 id={id}>{title}</h2>{tag}
        {actions && <div className="card-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** 卡片內的小卡。 */
export const Box = ({ title, children }: { title: string; children: ReactNode }) => <div className="box"><h3>{title}</h3>{children}</div>;
