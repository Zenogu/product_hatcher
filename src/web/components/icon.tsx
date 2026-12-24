// 圖示只是輔助，一律對讀屏軟體隱藏；意思要由旁邊的文字或按鈕名稱說明。
const PATHS = {
  check: "M4 12l5 5L20 6",
  cross: "M6 6l12 12M18 6L6 18",
  lock: "M7 11h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2M8 11V8a4 4 0 0 1 8 0v3",
  warning: "M12 3l10 18H2zM12 10v4M12 17.5v.5",
  info: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18M12 11v5M12 7.5v.5",
  pause: "M9 6v12M15 6v12",
  dash: "M6 12h12",
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18M12 7v5l3 2",
  spinner: "M12 3a9 9 0 1 0 9 9",
  plus: "M12 5v14M5 12h14",
  back: "M20 12H5M11 6l-6 6 6 6",
  edit: "M4 20l1-5L16 4l4 4L9 19z",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  stop: "M7 6h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1",
  settings: "M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1",
} as const;
export type IconName = keyof typeof PATHS;

export const Icon = ({ name }: { name: IconName }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
