import { useEffect, useRef, type ReactNode } from "react";
import { STEPS, type ProjectFlow } from "../flow.ts";
import { hasNavigated } from "../navigation.ts";
import { pathTo, PROJECT_PAGES, type ProjectPage } from "../routes.ts";
import { Link } from "./button.tsx";
import { QuietCard } from "./decision.tsx";
import { Icon } from "./icon.tsx";

/** 右上角的狀態；沒有可儲存的內容時不給。 */
type Saved = "已儲存" | "尚未儲存";
const Logo = () => <div className="logo"><i aria-hidden="true" />ProdVigator</div>;

/** 不屬於任何專案的畫面：所有專案、Claude 設定。 */
export const PageLayout = ({ saved, children }: { saved?: Saved; children: ReactNode }) => (
  <>
    <header className="top"><Logo /><span /><span className="saved">{saved}</span></header>
    <main className="main"><div className="wide">{children}</div></main>
  </>
);

/** 已經做好的專案頁面。完成一頁就加一個，選單才會變成連結。 */
const BUILT: readonly ProjectPage[] = ["overview", "site", "personas", "tasks", "run", "report", "change"];

type ProjectLayoutProps = {
  page: ProjectPage;
  /** 建立前沒有。 */
  projectId?: string;
  name: string;
  /** 專案名稱下的一句狀態，例如「等你確認人設」。 */
  status: string;
  /** 由 projectFlow() 算出；資料還沒讀到就不給，選單全部維持未開放。 */
  flow?: ProjectFlow;
  saved?: Saved;
  /** 右側欄：一張 DecisionCard 或 QuietCard。 */
  aside?: ReactNode;
  children: ReactNode;
};

export function ProjectLayout({ page, projectId, name, status, flow, saved, aside, children }: ProjectLayoutProps) {
  return (
    <>
      <header className="top">
        <Logo />
        {page === "overview" ? <span /> : (
          <ol className="steps" aria-label="測試步驟">
            {STEPS.map((step) => {
              const now = step.page === page, done = !now && flow?.done.has(step.page);
              return (
                <li key={step.page} className={now ? "now" : done ? "done" : undefined} aria-current={now ? "step" : undefined}>
                  <span className="dot">{done && <Icon name="check" />}</span>{step.label}{done && <span className="sr-only">（已完成）</span>}
                </li>
              );
            })}
          </ol>
        )}
        <span className="saved">{saved}</span>
      </header>
      <div className="shell">
        <nav className="nav" aria-label="專案選單">
          <small>目前專案</small>
          <Link className="nav-new" to={pathTo({ page: "new-project" })}><Icon name="plus" />新增專案</Link>
          <div className="nav-project">
            <Link to={pathTo({ page: "projects" })} aria-label="回到所有專案"><Icon name="back" /></Link>
            <div><b>{name}</b><span>{status}</span></div>
          </div>
          <ul>
            {(Object.keys(PROJECT_PAGES) as ProjectPage[]).map((item) => {
              const current = item === page ? "page" : undefined;
              return (
                <li key={item}>
                  {projectId && flow?.open.has(item) && BUILT.includes(item)
                    ? <Link to={pathTo({ page: item, projectId })} aria-current={current}>{PROJECT_PAGES[item]}</Link>
                    : <span aria-current={current}>{PROJECT_PAGES[item]}<Closed /></span>}
                </li>
              );
            })}
          </ul>
          <Link className="nav-settings" to={pathTo({ page: "settings" })}><Icon name="settings" />Claude 設定</Link>
        </nav>
        <main className="main">{children}</main>
        <aside className="side" aria-label="需要你決定的事">
          <div>{aside ?? <QuietCard title="目前沒有要你決定的事"><p>需要你確認時，會出現在這裡。</p></QuietCard>}</div>
        </aside>
      </div>
    </>
  );
}
const Closed = () => <small className="closed">尚未開放</small>;

type HeadProps = { title: string; sub?: string; tag?: ReactNode; actions?: ReactNode };

/** 每頁一個主標題，同時設定分頁名稱。換頁後焦點會移到這裡。 */
export function PageHead({ title, sub, tag, actions }: HeadProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = `${title}｜ProdVigator`; }, [title]);
  // 資料讀到後標題可能整個換掉，原本在標題上的焦點會遺失，要接回來。換頁本身由 app.tsx 處理。
  useEffect(() => { if (hasNavigated() && document.activeElement === document.body) heading.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="head">
      <div><h1 ref={heading} tabIndex={-1}>{title}{tag}</h1>{sub && <p>{sub}</p>}</div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}
