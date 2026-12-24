import { HomePage } from "./pages/home.tsx";

const STEPS = ["網址與簡介", "受測人設", "測試任務", "執行測試", "查看報告", "修改介面（選用）"];
const MENU = ["網址與簡介", "受測人設", "測試任務", "執行測試", "測試報告", "修改介面"];

const Closed = () => <small className="closed">尚未開放</small>;

export function App() {
  return (
    <>
      <header className="top">
        <div className="logo"><i aria-hidden="true" />ProdVigator</div>
        <ol className="steps" aria-label="測試流程，尚未開始">
          {STEPS.map((step) => <li key={step}><span className="dot" aria-hidden="true" />{step}</li>)}
        </ol>
      </header>
      <div className="shell">
        <nav className="nav" aria-label="專案選單">
          <span className="label">目前專案</span>
          <span className="new">新增專案 <Closed /></span>
          <p className="project">還沒有專案</p>
          <ul>
            <li><a href="/" aria-current="page">專案總覽</a></li>
            {MENU.map((item) => <li key={item}><span>{item} <Closed /></span></li>)}
          </ul>
          <span className="settings">Claude 設定 <Closed /></span>
        </nav>
        <main className="main"><HomePage /></main>
      </div>
    </>
  );
}
