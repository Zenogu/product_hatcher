import { useId, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { navigate } from "../navigation.ts";
import { Icon, type IconName } from "./icon.tsx";

type Look = { primary?: boolean; small?: boolean; icon?: IconName };
const look = ({ primary, small }: Look, iconOnly: boolean) => ["btn", primary && "primary", small && "small", iconOnly && "icon-only"].filter(Boolean).join(" ");

type ButtonProps = Omit<ComponentProps<"button">, "disabled" | "className"> & Look & {
  /** 送出中：外觀停用且按了沒有作用，但保留鍵盤焦點。 */
  busy?: boolean;
  /** 停用的原因，會顯示在按鈕旁。原因已經寫在旁邊時給 true；沒有值就是可以按。 */
  blocked?: string | boolean | null;
};

/** 只有圖示時必須給 aria-label。 */
export function Button({ primary, small, icon, busy, blocked, onClick, children, type = "button", ...rest }: ButtonProps) {
  const reasonId = useId(), reason = typeof blocked === "string" && blocked;
  const button = (
    <button {...rest} type={type} className={look({ primary, small }, !children)} disabled={Boolean(blocked)} aria-disabled={busy || undefined}
      aria-describedby={reason ? reasonId : rest["aria-describedby"]}
      onClick={(event) => { if (busy) event.preventDefault(); else onClick?.(event); }}>
      {icon && <Icon name={icon} />}{children}
    </button>
  );
  return reason ? <><span className="blocked" id={reasonId}>{reason}</span>{button}</> : button;
}

/** 站內連結；按住 Ctrl 等開新分頁的方式照常可用。 */
export function Link({ to, onClick, ...rest }: Omit<ComponentProps<"a">, "href"> & { to: string }) {
  const go = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a {...rest} href={to} onClick={go} />;
}

/** 換頁用的按鈕外觀連結。 */
export const LinkButton = ({ to, primary, small, icon, children }: Look & { to: string; children: ReactNode }) => (
  <Link to={to} className={look({ primary, small }, false)}>{icon && <Icon name={icon} />}{children}</Link>
);
