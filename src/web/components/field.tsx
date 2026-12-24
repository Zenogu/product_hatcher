import { useId, type ComponentProps, type ReactNode } from "react";
import { Icon } from "./icon.tsx";

type FieldProps = { label: string; /** 標籤旁的灰字 */ hint?: string | undefined; /** 有內容就顯示紅框與這句說明 */ error?: string | null };

function Frame({ id, label, hint, error, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id}>{label}{hint && <small>{hint}</small>}</label>
      {children}
      {error && <p className="field-error" id={`${id}-error`}><Icon name="warning" />{error}</p>}
    </div>
  );
}
const invalid = (id: string, error: FieldProps["error"]) => ({ "aria-invalid": error ? true : undefined, "aria-describedby": error ? `${id}-error` : undefined });

export function TextField({ label, hint, error, ...input }: FieldProps & Omit<ComponentProps<"input">, "id" | "className">) {
  const id = useId();
  return <Frame id={id} label={label} hint={hint} error={error}><input {...input} {...invalid(id, error)} id={id} className="input" /></Frame>;
}

export function TextArea({ label, hint, error, ...input }: FieldProps & Omit<ComponentProps<"textarea">, "id" | "className">) {
  const id = useId();
  return <Frame id={id} label={label} hint={hint} error={error}><textarea {...input} {...invalid(id, error)} id={id} className="input" /></Frame>;
}

export function Select({ label, hint, error, ...input }: FieldProps & Omit<ComponentProps<"select">, "id" | "className">) {
  const id = useId();
  return <Frame id={id} label={label} hint={hint} error={error}><select {...input} {...invalid(id, error)} id={id} className="input" /></Frame>;
}

/**
 * 金鑰、帳號、密碼專用。刻意不接受 value：React 會把 value 寫進 HTML 屬性，機密就會留在頁面內容裡。
 * 用 ref 在送出時讀取並立刻清空，見 takeSecret()。
 */
export function SecretField({ masked = true, ...field }: FieldProps & { masked?: boolean } & Pick<ComponentProps<"input">, "ref" | "placeholder" | "onInput">) {
  return <TextField {...field} type={masked ? "password" : "text"} autoComplete="off" spellCheck={false} />;
}
export function takeSecret(input: HTMLInputElement): string {
  const { value } = input;
  input.value = "";
  return value;
}

type Option<T extends string> = { value: T; label: string; description?: string };
type ChoiceProps<T extends string> = { legend: string; options: readonly Option<T>[]; value: T | null; onChange: (value: T) => void; /** cards 有說明文字；pills 是短選項 */ look?: "cards" | "pills" };

/** 單選。用原生圓形選鈕，方向鍵可切換。 */
export function Choice<T extends string>({ legend, options, value, onChange, look = "cards" }: ChoiceProps<T>) {
  const name = useId();
  return (
    <fieldset className={`choice ${look}`}>
      <legend>{legend}</legend>
      {options.map((option) => (
        <label key={option.value}>
          <input type="radio" name={name} checked={option.value === value} onChange={() => onChange(option.value)} />
          <span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span>
        </label>
      ))}
    </fieldset>
  );
}
