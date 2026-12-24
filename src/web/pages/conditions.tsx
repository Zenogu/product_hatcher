// 存取條件：線框 access-login-form、access-data-form。帳號密碼只送到本機服務，畫面不保留。
import { useEffect, useRef, useState } from "react";
import type { Credential, Project } from "../../shared/generated/api.schema.d.ts";
import { type ApiFailure, createCredential, isUncertain, listCredentials, updateProject } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { useApi } from "../api/use-api.ts";
import type { LoadedFacts } from "../api/use-project.ts";
import { Button } from "../components/button.tsx";
import { Card } from "../components/card.tsx";
import { ConfirmDialog, Dialog } from "../components/dialog.tsx";
import { Choice, SecretField, Select, takeSecret, TextArea, TextField } from "../components/field.tsx";
import { Notice } from "../components/notice.tsx";
import { textError } from "../format.ts";

type Condition = Project["accessConditions"][number];
const KIND = { login: "登入", test_data: "現成資料", other: "其他條件" } satisfies Record<Condition["kind"], string>;
const MAX = 20;

const Reconfirm = () => <Notice tone="warn" title="人設與任務要重新確認"><p>存取條件改變後，人設會變成內容相同的新草稿，需要再確認一次；任務也要重新檢視。內容都會保留。</p></Notice>;
const Problem = ({ error, extra = "" }: { error: ApiFailure; extra?: string }) => (
  <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已儲存" : "條件尚未儲存"} live="alert">
    <p>{error.code === "version_conflict" ? "專案在其他地方改過了，已重新讀取最新內容。請確認後再儲存一次。" : error.message}{extra}</p>
  </Notice>
);

type FormProps = { facts: LoadedFacts; onClose: () => void; onSaved: (project: Project) => void; /** 專案已有較新版本 */ onStale: () => void };

/** 儲存整份條件；版本過期時請頁面重新讀取，對話框與已填的內容留著。 */
async function saveConditions({ project }: LoadedFacts, conditions: Condition[], onStale: () => void): Promise<Project> {
  try { return await updateProject(project.projectId, { baseVersion: project.version, accessConditions: conditions }); }
  catch (error) { if ((error as ApiFailure).code === "version_conflict") onStale(); throw error; }
}

const NEW = "new";

export function LoginConditionDialog({ facts, onClose, onSaved, onStale }: FormProps) {
  const accounts = useApi("credentials", listCredentials), [made, setMade] = useState<Credential | null>(null);
  const existing = [...(accounts.data?.items ?? []), ...(made && !accounts.data?.items.some((x) => x.credentialRef === made.credentialRef) ? [made] : [])];
  const [account, setAccount] = useState(NEW), [label, setLabel] = useState(""), [description, setDescription] = useState("");
  const [errors, setErrors] = useState<{ label?: string | null; username?: string | null; password?: string | null; description?: string | null }>({});
  const username = useRef<HTMLInputElement>(null), password = useRef<HTMLInputElement>(null), form = useRef<HTMLDivElement>(null);
  const { busy, error, run } = useAction();
  useEffect(() => { form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(); }, [errors]);

  function submit() {
    const next: typeof errors = { description: textError(description, 4000, "請說明什麼時候需要登入。") };
    if (account === NEW) {
      next.label = label.trim() ? null : "請填寫名稱。";
      next.username = username.current!.value ? null : "請填寫帳號。";
      next.password = password.current!.value ? null : error ? "請重新填寫密碼。" : "請填寫密碼。";
    }
    setErrors(next);
    if (Object.values(next).some(Boolean)) return;
    const secret = account === NEW ? { label: label.trim(), username: username.current!.value, password: takeSecret(password.current!) } : null;
    void run(async () => {
      let ref = account;
      if (secret) {
        const credential = await createCredential(secret);
        // 帳號已經存好；後面的步驟失敗時改成選用它，不會重複新增。
        setMade(credential); setAccount(credential.credentialRef);
        ref = credential.credentialRef;
      }
      onSaved(await saveConditions(facts, [...facts.project.accessConditions, { kind: "login", description: description.trim(), credentialRef: ref }], onStale));
    });
  }

  return (
    <Dialog title="新增登入條件" busy={busy} onClose={onClose} onSubmit={submit}
      footer={<><Button busy={busy} onClick={onClose}>取消</Button><Button type="submit" primary busy={busy}>{busy ? "儲存中" : "儲存"}</Button></>}>
      <div className="stack" ref={form}>
        {error && <Problem error={error} extra={account === NEW ? "密碼已從畫面清除，請重新填寫。" : ""} />}
        {facts.personas && <Reconfirm />}
        {existing.length > 0 && (
          <Select label="測試帳號" value={account} onChange={(event) => setAccount(event.target.value)}>
            <option value={NEW}>新增一組帳號</option>
            {existing.map((item) => <option key={item.credentialRef} value={item.credentialRef}>{item.label}</option>)}
          </Select>
        )}
        {account === NEW && (
          <>
            <TextField label="名稱" hint="之後只會看到這個名稱" value={label} maxLength={200} autoComplete="off" error={errors.label} onChange={(event) => setLabel(event.target.value)} />
            <div className="two">
              <SecretField ref={username} label="帳號" masked={false} error={errors.username} />
              <SecretField ref={password} label="密碼" error={errors.password} />
            </div>
          </>
        )}
        <TextArea label="說明" hint="會送到 Claude API，請勿寫密碼" placeholder="例如：查詢借閱紀錄前需要登入一般讀者帳號" value={description} error={errors.description} onChange={(event) => setDescription(event.target.value)} />
        <Notice title="請使用測試專用帳號"><p>帳號密碼加密存在這台電腦，不會送到 Claude，也不會出現在報告或匯出檔。</p></Notice>
      </div>
    </Dialog>
  );
}

const DATA_KINDS = [{ value: "test_data", label: KIND.test_data }, { value: "other", label: KIND.other }] as const;

function DataConditionDialog({ facts, onClose, onSaved, onStale }: FormProps) {
  const [kind, setKind] = useState<"test_data" | "other">("test_data"), [description, setDescription] = useState(""), [invalid, setInvalid] = useState<string | null>(null);
  const { busy, error, run } = useAction(), form = useRef<HTMLDivElement>(null);
  function submit() {
    const problem = textError(description, 4000, "請說明有哪些資料或條件。");
    setInvalid(problem);
    if (problem) return form.current?.querySelector("textarea")?.focus();
    void run(async () => onSaved(await saveConditions(facts, [...facts.project.accessConditions, { kind, description: description.trim(), credentialRef: null }], onStale)));
  }
  return (
    <Dialog title="新增資料條件" busy={busy} onClose={onClose} onSubmit={submit}
      footer={<><Button busy={busy} onClick={onClose}>取消</Button><Button type="submit" primary busy={busy}>{busy ? "儲存中" : "儲存"}</Button></>}>
      <div className="stack" ref={form}>
        {error && <Problem error={error} />}
        {facts.personas && <Reconfirm />}
        <Choice legend="種類" look="pills" options={DATA_KINDS} value={kind} onChange={setKind} />
        <TextArea label="說明" hint="會送到 Claude API" placeholder="例如：測試帳號內已有 2 本借閱中的書" value={description} error={invalid} onChange={(event) => setDescription(event.target.value)} />
        <p className="footnote">本工具不會替網站建立資料，請先在網站上準備好。</p>
      </div>
    </Dialog>
  );
}

function RemoveConditionDialog({ facts, index, onClose, onSaved, onStale }: FormProps & { index: number }) {
  const { busy, error, run } = useAction(), condition = facts.project.accessConditions[index]!;
  // 版本過期後清單可能已經不同，不能再依位置刪除。
  const stale = error?.code === "version_conflict";
  const remove = () => run(async () => onSaved(await saveConditions(facts, facts.project.accessConditions.filter((_, i) => i !== index), onStale)));
  return (
    <ConfirmDialog title={`要移除這項${KIND[condition.kind]}條件嗎？`} confirm={stale ? "關閉" : "移除"} busy={busy} onClose={onClose} onConfirm={() => (stale ? onClose() : void remove())}>
      {error && <Problem error={error} />}
      {facts.personas && <Reconfirm />}
      <p>{condition.description}</p>
      {condition.credentialRef && <p className="footnote">只移除條件；帳號仍保存在「Claude 設定」。使用它的任務要重新選擇帳號。</p>}
    </ConfirmDialog>
  );
}

type Open = { kind: "login" | "data" } | { kind: "remove"; index: number } | null;

export function AccessConditions({ facts, onSaved, onStale }: Omit<FormProps, "onClose">) {
  const [open, setOpen] = useState<Open>(null), conditions = facts.project.accessConditions;
  const accounts = useApi("credentials", listCredentials), full = conditions.length >= MAX;
  const props = { facts, onStale, onClose: () => setOpen(null), onSaved: (project: Project) => { setOpen(null); accounts.reload(); onSaved(project); } };
  const nameOf = (ref: string) => accounts.data ? accounts.data.items.find((item) => item.credentialRef === ref)?.label ?? "帳號已刪除，請重新新增登入條件" : "";
  return (
    <Card title="存取條件（選填）">
      <div className="stack">
        <p className="footnote">如果任務會用到登入或特定資料，可以現在補上；沒有就略過。</p>
        {conditions.length > 0 && (
          <ul className="rows">
            {conditions.map((condition, index) => (
              <li key={index}>
                <div><h3>{KIND[condition.kind]}{condition.credentialRef && `：${nameOf(condition.credentialRef)}`}</h3><p className="footnote pre">{condition.description}</p></div>
                <Button small aria-label={`移除第 ${index + 1} 項條件`} onClick={() => setOpen({ kind: "remove", index })}>移除</Button>
              </li>
            ))}
          </ul>
        )}
        <div className="row">
          <Button small blocked={full} onClick={() => setOpen({ kind: "login" })}>新增登入條件</Button>
          <Button small blocked={full && `最多 ${MAX} 項`} onClick={() => setOpen({ kind: "data" })}>新增資料條件</Button>
        </div>
      </div>
      {open?.kind === "login" && <LoginConditionDialog {...props} />}
      {open?.kind === "data" && <DataConditionDialog {...props} />}
      {open?.kind === "remove" && conditions[open.index] && <RemoveConditionDialog {...props} index={open.index} />}
    </Card>
  );
}
