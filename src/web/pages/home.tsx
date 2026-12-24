import { useEffect, useState } from "react";
import type { Settings } from "../../shared/generated/api.schema.d.ts";
import { getSettings } from "../api/client.ts";

type State = { status: "loading" } | { status: "failed"; message: string } | { status: "ready"; settings: Settings };

export function HomePage() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    getSettings().then(
      (settings) => { if (current) setState({ status: "ready", settings }); },
      (error: Error) => { if (current) setState({ status: "failed", message: error.message }); },
    );
    return () => { current = false; };
  }, [attempt]);

  const retry = () => { setState({ status: "loading" }); setAttempt((n) => n + 1); };

  return (
    <>
      <h1>專案總覽</h1>
      <p className="sub">目前只有專案骨架，還不能測試網站。</p>
      <section className="card" aria-labelledby="status-title">
        <h2 id="status-title">這台電腦的狀態</h2>
        {state.status === "loading" && <p role="status">讀取中…</p>}
        {state.status === "failed" && (
          <div role="alert">
            <p className="error">{state.message}</p>
            <button type="button" className="btn" onClick={retry}>再試一次</button>
          </div>
        )}
        {state.status === "ready" && <Status settings={state.settings} />}
      </section>
      <section className="card empty">
        <h2>還沒有專案</h2>
        <p>新增專案與網站測試的功能還在開發中。</p>
        <button type="button" className="btn" disabled>新增專案（尚未開放）</button>
      </section>
    </>
  );
}

const KEY_SOURCE = { environment: "已讀到，來自 .env 或電腦的環境變數", local_store: "已讀到，存在這台電腦" };

function Status({ settings }: { settings: Settings }) {
  return (
    <dl className="kv">
      <dt>本機服務</dt>
      <dd><span className="tag ok">✓ 已連線</span></dd>
      <dt>Claude 金鑰</dt>
      <dd>
        {settings.apiKeySource
          ? <>{KEY_SOURCE[settings.apiKeySource]} <span className="tag draft">尚未驗證是否有效</span></>
          : <><span className="tag warn">! 尚未設定</span> 設定方式請看 README.md</>}
      </dd>
      <dt>預定模型</dt>
      <dd>{settings.modelId} {settings.modelVerification === "candidate" && <span className="tag draft">尚未完成實測</span>}</dd>
      <dt>測試瀏覽器</dt>
      <dd>
        {settings.browserReady
          ? <span className="tag ok">✓ 已安裝</span>
          : <><span className="tag warn">! 尚未安裝</span> 請執行 npx playwright install chromium，再重新啟動</>}
      </dd>
    </dl>
  );
}
