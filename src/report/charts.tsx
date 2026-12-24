import { useEffect, useMemo, useRef, useState } from "react";
import { clickDensity, type Density } from "../shared/chart-data.ts";
import type { ActionEvent } from "../shared/generated/action-event.schema.d.ts";
import { actionText } from "./labels.ts";
import type { Filter } from "./model.ts";
import { at, ClickMark, Shot, useReport } from "./parts.tsx";

type Click = ActionEvent & { click: NonNullable<ActionEvent["click"]> };
type Props = { mode: "clicks" | "density"; filter: Filter; setFilter: (filter: Filter) => void; selected: string | null; select: (id: string) => void };

export function Charts({ mode, filter, setFilter, selected, select }: Props) {
  const { report } = useReport();
  const chart = useMemo(() => report.chart(filter), [report, filter]);
  const [pins, setPins] = useState(true);
  const empty = filter.personaIds.length === 0 || filter.taskIds.length === 0;
  // 沒有指定，或指定的畫面不在篩選範圍時，顯示點擊最多的那一張。
  const group = chart.groups.find((g) => g.screenGroupId === selected)
    ?? chart.groups.reduce<(typeof chart.groups)[number] | undefined>((best, g) => (!best || g.clickCount > best.clickCount ? g : best), undefined);
  // 同一網址的畫面排在一起，但不合併。
  const pages = [...new Set(chart.groups.map((g) => g.pageKey))];
  const ordered = pages.flatMap((page) => chart.groups.filter((g) => g.pageKey === page));
  const toggle = (key: keyof Filter, all: string[], id: string) =>
    setFilter({ ...filter, [key]: all.filter((x) => (x === id) !== filter[key].includes(x)) });
  const chips = (label: string, key: keyof Filter, items: { id: string; name: string }[]) => (
    <div className="row chips" role="group" aria-label={`篩選${label}`}>
      <span className="sm muted">{label}</span>
      {items.map(({ id, name }) => <button type="button" className="chip" key={id} aria-pressed={filter[key].includes(id)} onClick={() => toggle(key, items.map((x) => x.id), id)}>{name}</button>)}
    </div>
  );
  return (
    <>
      {chips("人設", "personaIds", report.personas.map((p) => ({ id: p.personaId, name: p.name })))}
      {chips("任務", "taskIds", report.tasks.map((t) => ({ id: t.taskId, name: t.name })))}
      {empty || !group ? (
        <section className="card empty">
          <h2>{empty ? "沒有符合的點擊" : "這個範圍沒有保存的畫面"}</h2>
          <p>{empty ? "請至少選一位人設和一個任務。" : "選取的項目沒有執行，或沒有留下畫面，所以沒有點擊可以顯示。"}</p>
          <button type="button" className="btn" onClick={() => setFilter(report.everything)}>全部選取</button>
        </section>
      ) : (
        <section className="card">
          <p className="sm muted gap" role="status">目前篩選共 {chart.totals.clickCount} 次點擊・{chart.totals.personaCount} 位人設・{chart.totals.taskCount} 個任務</p>
          <Screen key={mode} mode={mode} group={group} filter={filter} pins={pins} setPins={setPins} />
          <div className="thumbs" role="group" aria-label="選擇畫面">
            {ordered.map((g) => (
              <button type="button" className={`th${g === group ? " on" : ""}`} key={g.screenGroupId} aria-pressed={g === group} onClick={() => select(g.screenGroupId)}>
                <b>{report.groupName.get(g.screenGroupId)}</b>{g.clickCount} 次點擊
              </button>
            ))}
          </div>
          <p className="sm muted after">
            {mode === "clicks"
              ? "每個 × 是一次真實送出的 Agent 點擊。網址、捲動位置或彈窗不同，會分成不同畫面，不疊在一起。"
              : "顏色越深，代表 Agent 在附近點擊越多次，不代表真人會看哪裡或喜歡什麼。數字編號是問題位置，與深淺無關。"}
          </p>
        </section>
      )}
    </>
  );
}

type Group = ReturnType<ReturnType<typeof useReport>["report"]["chart"]>["groups"][number];
function Screen({ mode, group, filter, pins, setPins }: { mode: Props["mode"]; group: Group; filter: Filter; pins: boolean; setPins: (on: boolean) => void }) {
  const { report } = useReport();
  const name = report.groupName.get(group.screenGroupId)!, { viewport } = group;
  const clicks = group.clickActionIds.flatMap((id) => { const a = report.actionById.get(id); return a?.click ? [a as Click] : []; });
  const density = useMemo(() => (mode === "density" ? clickDensity(clicks.map((c) => c.click.point), viewport) : null), [mode, group]);
  const repeated = Object.values(Object.groupBy(clicks, (c) => `${c.click.point.x},${c.click.point.y}`)).flatMap((x) => (x && x.length > 1 ? [x] : []));
  const personas = group.personaIds.length === 1 ? `（${report.personaName.get(group.personaIds[0]!)}）` : "";
  const range = group.taskIds.length ? `・${group.taskIds.length} 個任務（${group.taskIds.map((id) => report.taskName.get(id)).join("、")}）` : "";
  return (
    <>
      <div className="bar">
        <h2>{mode === "density" && "Agent 點擊密度・"}{name}</h2>
        {report.issues.length > 0 && <label className="toggle"><input type="checkbox" checked={pins} onChange={(e) => setPins(e.target.checked)} />顯示問題編號</label>}
      </div>
      <p className="sm gap">{group.clickCount} 次點擊・{group.personaIds.length} 位人設{personas}{range}</p>
      {clicks.length === 0 && <div className="quote gap"><b>這個畫面沒有任何點擊</b><p>人設曾看到這個畫面，但沒有點擊{mode === "density" && "，所以不顯示深淺"}。</p></div>}
      <div className="stage">
        <Shot evidence={report.evidenceById.get(group.representativeEvidenceId)} dim={mode === "clicks" && clicks.length > 0} alt={`${name}的畫面，${clicks.length} 次點擊`}>
          {density && density.max > 0 && <Heat density={density} />}
          {mode === "clicks" && clicks.map((c) => <ClickMark key={c.actionId} point={c.click.point} viewport={viewport} />)}
          {mode === "clicks" && repeated.map((same) => <span className={`times${same[0]!.click.point.x > viewport.width * 0.8 ? " left" : ""}`} key={same[0]!.actionId} style={at(same[0]!.click.point, viewport)}>同一點 {same.length} 次</span>)}
          {pins && <Pins group={group} filter={filter} />}
        </Shot>
      </div>
      {density && density.max > 0 && (
        <div className="scale after"><span>少</span><i /><span>多（這張畫面最密集處：{Number(density.max.toFixed(1))}；在同一點每點一次加 1）</span></div>
      )}
      {clicks.length > 0 && (
        <details className="more">
          <summary>點擊清單（{clicks.length}）</summary>
          <table>
            <thead><tr><th scope="col">人設・任務</th><th scope="col">操作</th><th scope="col">視窗位置</th></tr></thead>
            <tbody>{clicks.map((c) => <tr key={c.actionId}><td>{report.attemptName(c)}</td><td>{actionText(c)}</td><td>{Math.round(c.click.point.x)}, {Math.round(c.click.point.y)}</td></tr>)}</tbody>
          </table>
        </details>
      )}
    </>
  );
}

/** 問題編號是另一層，大小固定，不影響熱度。同一位置的編號並排。 */
function Pins({ group, filter }: { group: Group; filter: Filter }) {
  const { report, open } = useReport();
  const shown = report.issues.flatMap((issue) => {
    const anchor = report.anchorOf(issue);
    const inFilter = report.attemptsOf(issue.affectedAttemptIds).some((a) => filter.personaIds.includes(a.personaId) && filter.taskIds.includes(a.taskId));
    return anchor?.screenGroupId === group.screenGroupId && inFilter ? [{ issue, point: anchor.point }] : [];
  });
  return Object.entries(Object.groupBy(shown, ({ point }) => `${point.x},${point.y}`)).map(([key, same]) => {
    const { point } = same![0]!;
    return (
      <span className={`pin${point.y < group.viewport.height * 0.12 ? " below" : ""}`} key={key} style={at(point, group.viewport)}>
        {same!.map(({ issue }) => <button type="button" className="num o" key={issue.issueId} aria-label={`問題 ${issue.number}：${issue.title}`} onClick={() => open({ kind: "issue", id: issue.issueId })}>{issue.number}</button>)}
      </span>
    );
  });
}

const STOPS = [[251, 234, 219], [226, 143, 64], [200, 85, 10]] as const;
/** 0～1 → 由淺到深的單一橘色；與刻度相同。 */
function shade(t: number): [number, number, number] {
  const i = t < 0.5 ? 0 : 1, k = t * 2 - i, from = STOPS[i]!, to = STOPS[i + 1]!;
  return [0, 1, 2].map((c) => Math.round(from[c]! + (to[c]! - from[c]!) * k)) as [number, number, number];
}
function Heat({ density }: { density: Density }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = ref.current!.getContext("2d")!, image = context.createImageData(density.columns, density.rows);
    density.values.forEach((value, i) => {
      const t = Math.min(1, value / density.max);
      image.data.set([...shade(t), Math.round(255 * Math.min(1, t * 8) * (0.55 + 0.35 * t))], i * 4);
    });
    context.putImageData(image, 0, 0);
  }, [density]);
  return <canvas className="heat" ref={ref} width={density.columns} height={density.rows} aria-hidden="true" />;
}
