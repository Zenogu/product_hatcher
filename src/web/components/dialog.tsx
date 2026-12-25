import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "./button.tsx";

type DialogProps = {
  title: string;
  size?: "small" | "medium" | "large";
  /** 送出中不可關閉。 */
  busy?: boolean;
  onClose: () => void;
  /** 有給就以表單包住，按 Enter 等於送出；主要按鈕用 type="submit"。 */
  onSubmit?: () => void;
  footer: ReactNode;
  children: ReactNode;
};

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]";

/** 需要時才放進畫面，關閉就移除。開啟時焦點移入，Tab 留在裡面，Esc 等於取消，關閉後回到原按鈕。 */
export function Dialog({ title, size = "medium", busy = false, onClose, onSubmit, footer, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();

  useLayoutEffect(() => {
    const dialog = ref.current!, opener = document.activeElement;
    dialog.showModal();
    // 焦點先到第一個欄位；沒有欄位就到頁尾第一個按鈕，也就是「取消」。
    (dialog.querySelector<HTMLElement>(".dialog-body :is(input, select, textarea)") ?? dialog.querySelector<HTMLElement>("footer button"))?.focus();
    return () => { dialog.close(); if (opener instanceof HTMLElement) opener.focus(); };
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return; // 注音等輸入法選字時的按鍵
    if (event.key === "Escape") {
      event.preventDefault();
      if (!busy) onClose();
    } else if (event.key === "Tab") {
      const items = [...ref.current!.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const edge = event.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement !== edge) return;
      event.preventDefault();
      (event.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  }

  const content = (
    <>
      <header><h2 id={id}>{title}</h2><Button icon="cross" aria-label="關閉" busy={busy} onClick={onClose} /></header>
      <div className="dialog-body">{children}</div>
      <footer>{footer}</footer>
    </>
  );
  return (
    <dialog ref={ref} className={size} aria-labelledby={id} onKeyDown={onKeyDown} onCancel={(event) => event.preventDefault()}>
      {onSubmit
        ? <form noValidate onSubmit={(event) => { event.preventDefault(); if (!busy) onSubmit(); }}>{content}</form>
        : <div className="dialog-frame">{content}</div>}
    </dialog>
  );
}

type ConfirmProps = { title: string; confirm: string; /** 取消按鈕的文字 */ cancel?: string; busy?: boolean; onConfirm: () => void; onClose: () => void; children: ReactNode };

/** 移除、取代等動作前的確認。 */
export const ConfirmDialog = ({ title, confirm, cancel = "取消", busy = false, onConfirm, onClose, children }: ConfirmProps) => (
  <Dialog title={title} size="small" busy={busy} onClose={onClose}
    footer={<><Button busy={busy} onClick={onClose}>{cancel}</Button><Button primary busy={busy} onClick={onConfirm}>{confirm}</Button></>}>
    {children}
  </Dialog>
);
