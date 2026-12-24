// Claude 設定：線框 key-*（docs/ux/wireframes/）。
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Credential, Settings } from "../../shared/generated/api.schema.d.ts";
import { ApiFailure, createCredential, deleteApiKey, deleteCredential, getSettings, listCredentials, setApiKey } from "../api/client.ts";
import { useApi } from "../api/use-api.ts";
import { Button, LinkButton } from "../components/button.tsx";
import { Box, Card } from "../components/card.tsx";
import { ConfirmDialog, Dialog } from "../components/dialog.tsx";
import { SecretField, takeSecret, TextField } from "../components/field.tsx";
import { Icon } from "../components/icon.tsx";
import { PageHead, PageLayout } from "../components/layout.tsx";
import { Notice } from "../components/notice.tsx";
import { Failed, Loading, Working } from "../components/states.tsx";
import { Tag } from "../components/tag.tsx";
import { navigate } from "../navigation.ts";
import { pathTo } from "../routes.ts";

const PROJECTS = pathTo({ page: "projects" }), SETTINGS = pathTo({ page: "settings" }), CHANGE_KEY = pathTo({ page: "settings-key" });

/** changing：網址是 /settings/key，也就是更換已經存好的金鑰。 */
export function SettingsPage({ changing = false }: { changing?: boolean }) {
  const { data: settings, error, loading, reload, setData } = useApi("settings", getSettings);
  const [removed, setRemoved] = useState(false);

  if (!settings) return (
    <PageLayout>
      <PageHead title="Claude 設定" sub="所有專案共用這組設定" />
      {loading && <Card title="連線狀態"><Loading label="讀取設定" /></Card>}
      {error && <Failed title="讀不到設定" error={error} onRetry={reload} />}
    </PageLayout>
  );
  if (!settings.apiKeyConfigured) return <KeySetup removed={removed} onSaved={() => navigate(PROJECTS)} />;
  // 來自電腦環境的金鑰不能在這裡更換，直接開啟網址也一樣。
  if (changing && settings.apiKeySource !== "environment") return <KeySetup replacing onSaved={() => navigate(SETTINGS, { replace: true })} />;
  return <SettingsView settings={settings} onKeyRemoved={(next) => { setRemoved(true); setData(next); }} />;
}

// ---- 輸入金鑰 ----

/** 請求可能已經送達，只是沒收到回覆；不能說沒有完成。 */
const isUncertain = ({ code }: ApiFailure) => code === "offline" || code === "unreadable";

type KeyProblem = { title: string; message: string; tone: "warn" | "bad"; field?: string };

function keyProblem(error: ApiFailure): KeyProblem {
  if (isUncertain(error)) return { tone: "warn", title: "沒有收到結果，不確定是否已儲存", message: `${error.message}重新整理這一頁可以看到目前狀態。` };
  switch (error.code) {
    case "api_key_rejected": return {
      tone: "bad", title: "金鑰沒有通過驗證，尚未儲存", message: "Claude 回覆這組金鑰無效或沒有權限。請到 Claude 主控台確認後重新貼上。",
      field: "請檢查是否完整複製，前後沒有多餘空白。",
    };
    case "model_unavailable": return { tone: "warn", title: "目前連不上 Claude，尚未儲存", message: "無法確認金鑰是否有效。請檢查網路後再試一次。" };
    default: return { tone: "bad", title: "金鑰尚未儲存", message: error.message };
  }
}

function KeySetup({ replacing = false, removed = false, onSaved }: { replacing?: boolean; removed?: boolean; onSaved: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(true), [checking, setChecking] = useState(false), [problem, setProblem] = useState<KeyProblem | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // 移除金鑰後，原本的按鈕已經不在畫面上。
  useEffect(() => { if (removed) document.querySelector<HTMLElement>("h1")?.focus(); }, []);
  // 驗證失敗後回到欄位，讓使用者直接重貼。
  useEffect(() => { if (problem) input.current?.focus(); }, [problem]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (checking || !input.current) return;
    const apiKey = takeSecret(input.current).trim();
    setEmpty(true); setProblem(null); setInvalid(null);
    if (apiKey.length < 10 || apiKey.length > 500) {
      setInvalid("金鑰長度不對，請確認是否完整複製後重新貼上。");
      return input.current.focus();
    }
    setChecking(true);
    try {
      await setApiKey(apiKey);
      // 等待時使用者可能已經自己離開，不要再把畫面拉走。
      if (mounted.current) onSaved();
    } catch (error) {
      if (!(error instanceof ApiFailure)) throw error;
      setChecking(false);
      setProblem(keyProblem(error));
    }
  }

  return (
    <PageLayout>
      {replacing
        ? <PageHead title="更換金鑰" sub="新的金鑰通過驗證後，才會取代原本的金鑰" />
        : <PageHead title="連接你的 Claude 帳號" sub="首次使用需要設定一次，之後不必每次填寫" />}
      {removed && !problem && !checking && <Notice tone="ok" title="金鑰已從這台電腦移除" live="status" />}
      {problem && <Notice tone={problem.tone} title={problem.title} live="alert"><p>{problem.message}</p></Notice>}
      <Card title="貼上金鑰" number={1}>
        {checking ? <Working title="正在驗證金鑰">只確認能否連線，不會產生 AI 內容。</Working> : (
          <form className="stack" noValidate onSubmit={submit}>
            <SecretField ref={input} label="API 金鑰" hint="只存在這台電腦，畫面不會再顯示內容" placeholder="貼上從 Claude 主控台取得的金鑰"
              error={invalid ?? problem?.field} onInput={(event) => setEmpty(!event.currentTarget.value.trim())} />
            <div className="row end">
              <LinkButton to={replacing ? SETTINGS : PROJECTS}>{replacing ? "取消" : "之後再設定"}</LinkButton>
              <Button type="submit" primary blocked={empty ? "請先貼上金鑰" : null}>{problem ? "重新驗證" : "驗證並儲存"}</Button>
            </div>
          </form>
        )}
      </Card>
      <SentToClaude number={2} />
    </PageLayout>
  );
}

const SentToClaude = ({ number }: { number?: number }) => (
  <Card title="哪些內容會送到 Claude" number={number}>
    <div className="two">
      <Box title="會送到 Claude API">
        <ul><li>專案網址與簡介</li><li>人設與測試任務</li><li>測試時的畫面截圖與畫面上的文字</li><li>使用「修改介面」時，你提供的相關原始碼</li></ul>
      </Box>
      <Box title="不會送出">
        <ul><li>測試帳號的帳號與密碼：由本機填入，畫面上的密碼會遮住</li><li>API 金鑰：只用來連線，不會出現在報告、匯出檔或紀錄中</li></ul>
      </Box>
    </div>
    <p className="footnote">簡介與任務會原樣送出，請不要寫入密碼、個資或不能外流的內容。費用由你的 Claude 帳號支付。</p>
  </Card>
);

// ---- 已設定 ----

export function SettingsSummary({ settings }: { settings: Settings }) {
  const rows: [string, ReactNode][] = [
    ["Claude 金鑰", {
      // 只有在這一頁輸入的金鑰，儲存前驗證過；環境設定的還沒有。
      local_store: <Tag tone="ok" icon="check">已連接</Tag>,
      environment: <><Tag tone="ok" icon="check">已設定</Tag><Tag tone="draft">尚未驗證是否有效</Tag></>,
      none: <Tag tone="warn" icon="warning">尚未設定</Tag>,
    }[settings.apiKeySource ?? "none"]],
    ...(settings.apiKeySource ? [["金鑰來源", settings.apiKeySource === "environment"
      ? "這台電腦的環境設定。要更換或移除，請修改系統環境變數或 .env 檔，再重新啟動本工具。"
      : "在此工具輸入，已加密存在這台電腦"] as [string, ReactNode]] : []),
    ["使用模型", <>{settings.modelId}{settings.modelVerification === "candidate" && <Tag tone="draft">尚未完成實測</Tag>}</>],
    ["測試瀏覽器", settings.browserReady ? <Tag tone="ok" icon="check">已就緒</Tag> : <Tag tone="warn" icon="warning">尚未就緒</Tag>],
  ];
  return <dl className="facts">{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

function SettingsView({ settings, onKeyRemoved }: { settings: Settings; onKeyRemoved: (settings: Settings) => void }) {
  const [removing, setRemoving] = useState(false);
  const fixed = settings.apiKeySource === "environment";
  return (
    <PageLayout saved="已儲存">
      <PageHead title="Claude 設定" sub="所有專案共用這組設定" actions={<LinkButton to={PROJECTS}>回到所有專案</LinkButton>} />
      {!settings.browserReady && (
        <Notice tone="warn" title="測試瀏覽器還沒準備好">
          <p>可以先編輯專案，但無法檢查網址或開始測試。請依安裝說明安裝測試瀏覽器，再重新啟動本工具。</p>
        </Notice>
      )}
      <Card title="連線狀態">
        <SettingsSummary settings={settings} />
        <div className="row end">
          {fixed
            ? <><Button blocked="由電腦環境設定，不能在這裡變更">移除金鑰</Button><Button blocked>更換金鑰</Button></>
            : <><Button onClick={() => setRemoving(true)}>移除金鑰</Button><LinkButton to={CHANGE_KEY}>更換金鑰</LinkButton></>}
        </div>
      </Card>
      <Credentials />
      <SentToClaude />
      {removing && <RemoveKey onClose={() => setRemoving(false)} onRemoved={onKeyRemoved} />}
    </PageLayout>
  );
}

/** 送出一個動作並記住進行中與錯誤；失敗時留在原畫面。 */
function useAction() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<ApiFailure | null>(null);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(null);
    try { await action(); } catch (caught) {
      if (!(caught instanceof ApiFailure)) throw caught;
      setError(caught);
    } finally { setBusy(false); }
  }
  return { busy, error, run };
}

function RemoveKey({ onClose, onRemoved }: { onClose: () => void; onRemoved: (settings: Settings) => void }) {
  const { busy, error, run } = useAction();
  return (
    <ConfirmDialog title="要移除這組金鑰嗎？" confirm="移除金鑰" busy={busy} onClose={onClose}
      onConfirm={() => void run(async () => { const next = await deleteApiKey(); onClose(); onRemoved(next); })}>
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已移除" : "金鑰沒有移除"} live="alert"><p>{error.message}</p></Notice>}
      <p>移除後，產生人設、任務、測試、分析與修改計畫都無法使用。已存的報告仍可查看與匯出。</p>
    </ConfirmDialog>
  );
}

// ---- 測試帳號 ----

function Credentials() {
  const { data, error, loading, reload, setData } = useApi("credentials", listCredentials);
  const [adding, setAdding] = useState(false), [deleting, setDeleting] = useState<Credential | null>(null), [message, setMessage] = useState("");
  const add = useRef<HTMLButtonElement>(null), removed = useRef(false);
  // 刪除後原本的按鈕已經消失；等對話框關閉，焦點改到新增按鈕。
  useEffect(() => {
    if (deleting || !removed.current) return;
    removed.current = false;
    add.current?.focus();
  }, [deleting]);
  const items = data?.items ?? [];

  const added = (credential: Credential) => { setAdding(false); setData({ items: [...items, credential] }); setMessage(`已新增「${credential.label}」。`); };
  function deleted({ credentialRef, label }: Credential, already: boolean) {
    removed.current = true;
    setDeleting(null);
    if (already) reload(); else setData({ items: items.filter((item) => item.credentialRef !== credentialRef) });
    setMessage(already ? `「${label}」先前已經不在，清單已重新讀取。` : `已刪除「${label}」。`);
  }

  return (
    <Card title="測試帳號" actions={<Button ref={add} small icon="plus" blocked={data ? null : "清單讀取後才能新增"} onClick={() => { setMessage(""); setAdding(true); }}>新增測試帳號</Button>}>
      {loading && !data && <Loading label="讀取測試帳號" />}
      {error && <Failed title="讀不到測試帳號" error={error} onRetry={reload} />}
      {data && items.length === 0 && <p>還沒有測試帳號。受測網站需要登入時再新增即可。</p>}
      {items.length > 0 && (
        <ul className="accounts">
          {items.map((item) => (
            <li key={item.credentialRef}>
              <Icon name="lock" />
              <div><h3>{item.label}</h3><p className="footnote">供「登入」條件使用</p></div>
              <Button small aria-label={`刪除 ${item.label}`} onClick={() => { setMessage(""); setDeleting(item); }}>刪除</Button>
            </li>
          ))}
        </ul>
      )}
      <p className="message" role="status">{message}</p>
      <p className="footnote">只顯示名稱。帳號與密碼存檔後不再顯示；要修改請刪除後重新新增。</p>
      {adding && <AddCredential onClose={() => setAdding(false)} onAdded={added} />}
      {deleting && <DeleteCredential credential={deleting} onClose={() => setDeleting(null)} onDeleted={deleted} />}
    </Card>
  );
}

function AddCredential({ onClose, onAdded }: { onClose: () => void; onAdded: (credential: Credential) => void }) {
  const [label, setLabel] = useState(""), [missing, setMissing] = useState<{ label?: string; username?: string; password?: string }>({});
  const username = useRef<HTMLInputElement>(null), password = useRef<HTMLInputElement>(null), form = useRef<HTMLDivElement>(null);
  const { busy, error, run } = useAction();
  useEffect(() => { form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(); }, [missing]);

  function submit() {
    const user = username.current!, secret = password.current!;
    const next = {
      ...(!label.trim() && { label: "請填寫名稱。" }),
      ...(!user.value && { username: "請填寫帳號。" }),
      ...(!secret.value && { password: error ? "請重新填寫密碼。" : "請填寫密碼。" }),
    };
    setMissing(next);
    if (Object.keys(next).length) return;
    const body = { label: label.trim(), username: user.value, password: takeSecret(secret) };
    void run(async () => onAdded(await createCredential(body)));
  }

  return (
    <Dialog title="新增測試帳號" busy={busy} onClose={onClose} onSubmit={submit}
      footer={<><Button busy={busy} onClick={onClose}>取消</Button><Button type="submit" primary busy={busy}>{busy ? "儲存中" : "儲存"}</Button></>}>
      <div className="stack" ref={form}>
        {error && (
          <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已儲存" : "測試帳號尚未儲存"} live="alert">
            <p>{error.message}密碼已從畫面清除，再試一次時請重新填寫。</p>
          </Notice>
        )}
        <TextField label="名稱" hint="之後只會看到這個名稱" value={label} maxLength={200} autoComplete="off" error={missing.label} onChange={(event) => setLabel(event.target.value)} />
        <div className="two">
          <SecretField ref={username} label="帳號" masked={false} error={missing.username} />
          <SecretField ref={password} label="密碼" error={missing.password} />
        </div>
        <Notice title="請使用測試專用帳號"><p>帳號密碼加密存在這台電腦，不會送到 Claude，也不會出現在報告或匯出檔。</p></Notice>
      </div>
    </Dialog>
  );
}

type DeleteProps = { credential: Credential; onClose: () => void; onDeleted: (credential: Credential, already: boolean) => void };

function DeleteCredential({ credential, onClose, onDeleted }: DeleteProps) {
  const { busy, error, run } = useAction();
  const confirm = () => run(async () => {
    let already = false;
    try { await deleteCredential(credential.credentialRef); } catch (caught) {
      if (!(caught instanceof ApiFailure && caught.code === "not_found")) throw caught;
      already = true;
    }
    onDeleted(credential, already);
  });
  return (
    <ConfirmDialog title={`要刪除「${credential.label}」嗎？`} confirm="刪除" busy={busy} onClose={onClose} onConfirm={() => void confirm()}>
      {error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已刪除" : "測試帳號沒有刪除"} live="alert"><p>{error.message}</p></Notice>}
      <p>刪除後無法復原。使用這個帳號的任務，要重新選擇測試帳號才能開始測試。</p>
    </ConfirmDialog>
  );
}
