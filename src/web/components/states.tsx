import type { ReactNode } from "react";
import type { ApiFailure } from "../api/client.ts";
import { Button } from "./button.tsx";
import { Icon } from "./icon.tsx";
import { Notice } from "./notice.tsx";

/** 首次讀取：灰色區塊佔位。 */
export const Loading = ({ label = "讀取中" }: { label?: string }) => (
  <div className="loading" role="status"><span className="sr-only">{label}</span><i /><i /><i /></div>
);

/** 產生、檢查、分析等較久的工作：轉圈加一句說明。不顯示估計時間。 */
export const Working = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="working" role="status"><span className="spinner"><Icon name="spinner" /></span><div><h3>{title}</h3><p>{children}</p></div></div>
);

export const Empty = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <div className="empty"><h3>{title}</h3><p>{children}</p>{action}</div>
);

/** 讀取失敗。只有契約標示可重試時才顯示「再試一次」。 */
export const Failed = ({ title, error, onRetry }: { title: string; error: ApiFailure; onRetry: () => void }) => (
  <Notice tone={error.retryable ? "warn" : "bad"} title={title} live="alert">
    <p>{error.message}</p>
    {error.retryable && <Button small onClick={onRetry}>再試一次</Button>}
  </Notice>
);
