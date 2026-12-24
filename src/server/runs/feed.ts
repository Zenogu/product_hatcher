// 進度事件的補送與即時傳送（docs/architecture/api-and-events.md「進度事件」）。這裡只轉送已經寫入檔案的事件。
import type { RunEvent } from "../../shared/generated/run-event.schema.d.ts";

type Send = (event: RunEvent) => void;
export type Feed = ReturnType<typeof createFeed>;

export function createFeed(readEvents: (runId: string) => Promise<RunEvent[]>) {
  const listeners = new Map<string, Set<Send>>();
  return {
    /** 事件寫入檔案後呼叫。 */
    publish(event: RunEvent): void { for (const send of listeners.get(event.runId) ?? []) send(event); },
    /**
     * 先補送 after 之後的事件，再接著送新的；不重複、不跳號。回傳取消函式。
     * 先登記再讀檔：讀檔期間發生的事件暫存起來，才不會漏掉。
     */
    async follow(runId: string, after: number, deliver: Send): Promise<() => void> {
      let last = after, waiting: RunEvent[] | null = [];
      const pass: Send = (event) => { if (event.eventSeq > last) { last = event.eventSeq; deliver(event); } };
      const receive: Send = (event) => { if (waiting) waiting.push(event); else pass(event); };
      const group = listeners.get(runId) ?? new Set<Send>();
      listeners.set(runId, group.add(receive));
      const cancel = () => { group.delete(receive); if (!group.size && listeners.get(runId) === group) listeners.delete(runId); };
      try { for (const event of await readEvents(runId)) pass(event); } catch (error) { cancel(); throw error; }
      const missed = waiting;
      waiting = null;
      missed.forEach(pass);
      return cancel;
    },
  };
}

/** 事件的 SSE 格式；JSON 只有一行，所以不會被內容中的換行截斷。 */
export const frame = (event: RunEvent): string => `id: ${event.eventSeq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
