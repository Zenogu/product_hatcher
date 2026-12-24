// 換頁：用瀏覽器內建的歷史紀錄，上一頁、下一頁與重新整理都照常運作。
import { useSyncExternalStore } from "react";

const CHANGED = "uxt:navigate";

let moved = false;
/** 是否已在站內換過頁；第一次載入時不移動焦點。 */
export const hasNavigated = () => moved;

export function navigate(path: string, { replace = false } = {}): void {
  if (replace) history.replaceState(null, "", path);
  else if (path !== location.pathname) history.pushState(null, "", path);
  window.dispatchEvent(new Event(CHANGED));
  window.scrollTo(0, 0);
}

function subscribe(notify: () => void) {
  const changed = () => { moved = true; notify(); };
  window.addEventListener("popstate", changed);
  window.addEventListener(CHANGED, changed);
  return () => { window.removeEventListener("popstate", changed); window.removeEventListener(CHANGED, changed); };
}
export const usePathname = () => useSyncExternalStore(subscribe, () => location.pathname);
