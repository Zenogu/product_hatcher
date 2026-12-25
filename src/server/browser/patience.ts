// 電腦太忙時，本程式自己會停住幾秒到幾十秒（實測最長 38 秒）。這段時間不能算成網站或瀏覽器沒有回應。
const TICK = 500;

/** 經過 ms 才呼叫 onLate；本程式停住的時間不算。剛恢復時會先收下已經到達的結果，不會立刻判定逾時。回傳取消函式。 */
export function patientTimer(ms: number, onLate: () => void): () => void {
  let left = ms, last = performance.now(), timer: NodeJS.Timeout;
  const wait = () => { timer = setTimeout(tick, Math.min(TICK, Math.max(0, left))); };
  const tick = () => {
    const now = performance.now();
    left -= Math.min(now - last, TICK * 2);
    last = now;
    if (left <= 0) onLate(); else wait();
  };
  wait();
  return () => clearTimeout(timer);
}

/** 開始計算本程式停住的時間；呼叫回傳的函式會停止計算，並回報總共停住幾毫秒。 */
export function watchStalls(): () => number {
  let last = performance.now(), stalled = 0;
  const check = () => { const now = performance.now(), extra = now - last - TICK; if (extra > TICK) stalled += extra; last = now; };
  const timer = setInterval(check, TICK);
  return () => { clearInterval(timer); check(); return stalled; };
}
