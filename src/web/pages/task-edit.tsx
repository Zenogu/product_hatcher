// 編輯與新增任務：線框 task-edit、task-edit-invalid。
import { useEffect, useRef, useState } from "react";
import type { Credential, Task, Tasks, TaskSpecView } from "../../shared/generated/api.schema.d.ts";
import { isUncertain } from "../api/client.ts";
import { useAction } from "../api/use-action.ts";
import { Button } from "../components/button.tsx";
import { Dialog } from "../components/dialog.tsx";
import { Choice, Select, TextArea, TextField } from "../components/field.tsx";
import { Icon } from "../components/icon.tsx";
import { Notice } from "../components/notice.tsx";
import { errorKey, newBoundary, newCriterion, readForm, RULES, type TaskErrors, type TaskForm } from "./task-form.ts";

const LOGIN = [{ value: "not_required", label: "不需登入" }, { value: "logged_in", label: "要先登入" }, { value: "logged_out", label: "要先登出" }] as const;
const SESSION = [{ value: "fresh", label: "全新" }, { value: "continue", label: "接續前一個任務" }] as const;
const CHECKS = [{ value: "semantic", label: "由 AI 看最後的畫面判斷" }, { value: "visible_text", label: "畫面出現指定文字" }, { value: "url_contains", label: "網址包含指定文字" }] as const;

type Props = {
  tasks: readonly Task[];
  /** 編輯時是原本的任務；新增時為 null，會排在最後。 */
  before: Task | null;
  initial: TaskForm;
  /** 專案登入條件中的帳號。 */
  accounts: readonly Credential[];
  onSave: (tasks: Tasks) => Promise<TaskSpecView>;
  onSaved: (view: TaskSpecView) => void;
  onDelete: () => void;
  onClose: (stale: boolean) => void;
  onLoadLatest: () => void;
};

export function EditTask({ tasks, before, initial, accounts, onSave, onSaved, onDelete, onClose, onLoadLatest }: Props) {
  const [form, setForm] = useState(initial), [tried, setTried] = useState(0), [refused, setRefused] = useState<{ form: TaskForm; errors: TaskErrors; other: string[] } | null>(null);
  const body = useRef<HTMLDivElement>(null), { busy, error, run } = useAction();
  const index = before ? tasks.findIndex((t) => t.taskId === before.taskId) : tasks.length, earlier = tasks.slice(0, index);
  const { task, errors } = readForm(form, before ?? undefined), server = refused?.form === form ? refused : null;
  const shown: TaskErrors = { ...(tried > 0 && errors), ...server?.errors }, count = Object.keys(shown).length;
  const stale = error?.code === "version_conflict";
  const set = (change: Partial<TaskForm>) => setForm((old) => ({ ...old, ...change }));
  const at = <T,>(list: T[], i: number, change: Partial<T>) => list.map((item, n) => (n === i ? { ...item, ...change } : item));
  useEffect(() => { if (tried || refused) body.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(); }, [tried, refused]);

  function submit() {
    setTried((n) => n + 1);
    if (Object.keys(errors).length) return;
    const next = (before ? tasks.map((t) => (t.taskId === task.taskId ? task : t)) : [...tasks, task]) as unknown as Tasks;
    void run(async () => {
      try { onSaved(await onSave(next)); } catch (caught) {
        const details = (caught as { details?: { path: string; message: string }[] }).details ?? [];
        if (details.length) {
          const found: TaskErrors = {}, other: string[] = [];
          for (const { path, message } of details) {
            const key = errorKey(path, index), owner = Number(/^\/tasks\/(\d+)/.exec(path)?.[1]);
            if (key) found[key] ??= message; else other.push(owner >= 0 && owner !== index ? `任務 ${owner + 1}：${message}` : message);
          }
          setRefused({ form, errors: found, other });
        }
        throw caught;
      }
    });
  }

  return (
    <Dialog title={before ? `編輯任務 ${index + 1}` : "新增任務"} size="large" busy={busy} onClose={() => onClose(stale)} onSubmit={submit} footer={stale
      ? <><Button onClick={() => onClose(true)}>關閉</Button><Button primary onClick={onLoadLatest}>載入最新內容</Button></>
      : <>
          {before && <span className="apart"><Button busy={busy} blocked={tasks.length <= RULES.tasks.min && `至少要有 ${RULES.tasks.min} 個任務`} onClick={onDelete}>刪除任務</Button></span>}
          <Button busy={busy} onClick={() => onClose(false)}>取消</Button><Button type="submit" primary busy={busy}>{busy ? "儲存中" : "儲存"}</Button>
        </>}>
      <div className="stack" ref={body}>
        {stale ? <Notice tone="warn" title="這份任務在其他地方改過了" live="alert"><p>為了避免蓋掉較新的內容，剛才的修改沒有儲存。載入最新內容後，這裡的修改會消失，需要的話請先複製。</p></Notice>
          : count > 0 ? <Notice tone="bad" title={`有 ${count} 個欄位需要修正`} live="alert">{server?.other.map((text) => <p key={text}>{text}</p>)}</Notice>
          : error && <Notice tone="bad" title={isUncertain(error) ? "沒有收到結果，不確定是否已儲存" : "任務尚未儲存"} live="alert">
              {server?.other.length ? server.other.map((text) => <p key={text}>{text}</p>) : <p>{error.message}</p>}<p>你輸入的內容還在。</p>
            </Notice>}
        <div className="two">
          <TextField label="任務名稱" value={form.name} autoComplete="off" error={shown.name} onChange={(e) => set({ name: e.target.value })} />
          <TextField label="起始網址" value={form.startUrl} type="url" autoComplete="off" spellCheck={false} error={shown.startUrl} onChange={(e) => set({ startUrl: e.target.value })} />
        </div>
        <TextArea label="任務目標" hint="只寫要完成什麼，不寫入口或步驟" rows={2} value={form.goal} error={shown.goal} onChange={(e) => set({ goal: e.target.value })} />
        <div className="two">
          <Choice legend="開始時的瀏覽器" look="pills" options={index === 0 ? SESSION.slice(0, 1) : SESSION} value={form.session} onChange={(session) => set({ session })} />
          <Choice legend="登入狀態" look="pills" options={LOGIN} value={form.login} onChange={(login) => set({ login })} />
        </div>
        {form.login === "logged_in" && (accounts.length > 0 ? (
          <Select label="測試帳號" hint="沒選也能儲存草稿，但不能確認" value={form.credentialRef ?? ""} error={shown.credentialRef} onChange={(e) => set({ credentialRef: e.target.value || null })}>
            <option value="">尚未選擇</option>
            {form.credentialRef && !accounts.some((a) => a.credentialRef === form.credentialRef) && <option value={form.credentialRef}>原本的帳號已不能使用，請重新選擇</option>}
            {accounts.map((a) => <option key={a.credentialRef} value={a.credentialRef}>{a.label}</option>)}
          </Select>
        ) : <Notice title="專案還沒有測試帳號"><p>可以先儲存草稿，再從任務卡片新增測試帳號。選好帳號前不能確認。</p></Notice>)}
        <div className="two">
          <TextArea label="給 AI 用的資料" hint="一行一項，例如要查的書名；不要寫帳號密碼" rows={2} value={form.availableData} error={shown.availableData} onChange={(e) => set({ availableData: e.target.value })} />
          <TextArea label="需要的資料" hint={`一行一項，最多 ${RULES.requiredData} 項，可留空`} rows={2} value={form.requiredData} error={shown.requiredData} onChange={(e) => set({ requiredData: e.target.value })} />
        </div>
        {earlier.length > 0 && (
          <fieldset className="group checks">
            <legend>要先完成的任務<small>可不選</small></legend>
            {earlier.map((t, i) => (
              <label key={t.taskId}>
                <input type="checkbox" checked={form.prerequisiteTaskIds.includes(t.taskId)}
                  onChange={(e) => set({ prerequisiteTaskIds: earlier.map((x) => x.taskId).filter((id) => (id === t.taskId ? e.target.checked : form.prerequisiteTaskIds.includes(id))) })} />
                {i + 1}. {t.name}
              </label>
            ))}
          </fieldset>
        )}
        <fieldset className="group">
          <legend>成功條件<small>1 到 {RULES.criteria} 項，都要能從畫面看到</small></legend>
          {form.criteria.map((c, i) => (
            <div className="box" key={c.criterionId}>
              <div className="two">
                <TextField label={`怎樣算完成${form.criteria.length > 1 ? `（${i + 1}）` : ""}`} value={c.description} autoComplete="off" error={shown[`criteria.${i}.description`]} onChange={(e) => set({ criteria: at(form.criteria, i, { description: e.target.value }) })} />
                <Select label="怎麼檢查" value={c.check} onChange={(e) => set({ criteria: at(form.criteria, i, { check: e.target.value as typeof c.check }) })}>
                  {CHECKS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </div>
              {c.check !== "semantic" && <TextField label={c.check === "visible_text" ? "要出現的文字" : "網址要包含的文字"} value={c.expected} autoComplete="off" error={shown[`criteria.${i}.expected`]} onChange={(e) => set({ criteria: at(form.criteria, i, { expected: e.target.value }) })} />}
              {form.criteria.length > 1 && <div className="row end"><Button small aria-label={`移除第 ${i + 1} 項成功條件`} onClick={() => set({ criteria: form.criteria.filter((_, n) => n !== i) })}>移除</Button></div>}
            </div>
          ))}
          <div className="row"><Button small icon="plus" blocked={form.criteria.length >= RULES.criteria && `最多 ${RULES.criteria} 項`} onClick={() => set({ criteria: [...form.criteria, newCriterion()] })}>新增成功條件</Button></div>
        </fieldset>
        <div className="two">
          <TextField label="操作上限" hint={`每位人設，${RULES.maxActions.min} 到 ${RULES.maxActions.max} 次`} type="number" min={RULES.maxActions.min} max={RULES.maxActions.max} value={form.maxActions} error={shown.maxActions} onChange={(e) => set({ maxActions: e.target.value })} />
          <TextField label="連續幾次沒進展就停" hint={`${RULES.noProgressLimit.min} 到 ${RULES.noProgressLimit.max} 次`} type="number" min={RULES.noProgressLimit.min} max={RULES.noProgressLimit.max} value={form.noProgressLimit} error={shown.noProgressLimit} onChange={(e) => set({ noProgressLimit: e.target.value })} />
        </div>
        <div className="two">
          <TextArea label="可以操作的網站" hint={`一行一個，最多 ${RULES.origins} 個`} rows={2} spellCheck={false} value={form.origins} error={shown.origins} onChange={(e) => set({ origins: e.target.value })} />
          <TextArea label="操作範圍說明" rows={2} value={form.scope} error={shown.scope} onChange={(e) => set({ scope: e.target.value })} />
        </div>
        <fieldset className="group">
          <legend>停止邊界<small>碰到這些按鈕文字就停下，不會按下去；可留空</small></legend>
          {form.boundaries.map((b, i) => (
            <div className="box" key={b.boundaryId}>
              <div className="two">
                <TextField label={`說明${form.boundaries.length > 1 ? `（${i + 1}）` : ""}`} value={b.description} placeholder="例如：不可正式送出" autoComplete="off" error={shown[`boundaries.${i}.description`]} onChange={(e) => set({ boundaries: at(form.boundaries, i, { description: e.target.value }) })} />
                <TextArea label="按鈕文字" hint="一行一個" rows={2} value={b.labels} error={shown[`boundaries.${i}.labels`]} onChange={(e) => set({ boundaries: at(form.boundaries, i, { labels: e.target.value }) })} />
              </div>
              <div className="row end"><Button small aria-label={`移除第 ${i + 1} 項停止邊界`} onClick={() => set({ boundaries: form.boundaries.filter((_, n) => n !== i) })}>移除</Button></div>
            </div>
          ))}
          <div className="row"><Button small icon="plus" blocked={form.boundaries.length >= RULES.boundaries && `最多 ${RULES.boundaries} 項`} onClick={() => set({ boundaries: [...form.boundaries, newBoundary()] })}>新增停止邊界</Button></div>
          <p className="footnote"><Icon name="info" /> 只認得畫面上的文字；沒有文字的圖示按鈕擋不住，請改用測試站。</p>
        </fieldset>
        <TextField label="缺少條件時怎麼處理" value={form.missing} autoComplete="off" error={shown.missing} onChange={(e) => set({ missing: e.target.value })} />
      </div>
    </Dialog>
  );
}
