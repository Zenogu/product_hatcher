// 還沒有頁面使用的共用元件，在這裡用假資料全部顯示一次。只供測試，不在 src/ 內。
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../../../src/web/components/button.tsx";
import { Box, Card } from "../../../src/web/components/card.tsx";
import { DecisionCard, QuietCard } from "../../../src/web/components/decision.tsx";
import { ConfirmDialog, Dialog } from "../../../src/web/components/dialog.tsx";
import { Choice, Select, TextArea, TextField } from "../../../src/web/components/field.tsx";
import { PageHead, ProjectLayout } from "../../../src/web/components/layout.tsx";
import { Notice } from "../../../src/web/components/notice.tsx";
import { Empty, Loading, Working } from "../../../src/web/components/states.tsx";
import { StatusTag, Tag } from "../../../src/web/components/tag.tsx";
import "../../../src/web/styles.css";

const STATUSES = ["completed", "not_completed", "blocked_precondition", "execution_error", "interrupted", "not_run", "running", "pending", "blocker", "major", "minor"];
const LEVELS = [{ value: "low", label: "低" }, { value: "medium", label: "中" }, { value: "high", label: "高" }];
const RELATIONS = [{ value: "same", label: "同一版", description: "原始碼和剛才測試的網站相同" }, { value: "unknown", label: "不確定", description: "計畫會提醒你逐項核對" }];

function Gallery() {
  const [open, setOpen] = useState(null), [level, setLevel] = useState("low"), [relation, setRelation] = useState("same");
  const close = () => setOpen(null);
  return (
    <ProjectLayout page="personas" projectId="prj_demo" name="契約測試假資料：很長的專案名稱用來確認換行不會破版" status="等你確認人設" saved="尚未儲存"
      flow={{ open: new Set(["overview", "site", "personas", "run"]), done: new Set(["site"]) }}
      aside={<>
        <DecisionCard title="用這 6 位人設？" actions={<><Button>全部重新產生</Button><Button primary onClick={() => setOpen("confirm")}>確認並產生任務</Button></>}>
          <ul><li>確認後，才會依這些人設產生測試任務。</li><li>任務會由 Claude 產生，費用由你的帳號支付。</li></ul>
        </DecisionCard>
        <DecisionCard label="等你修正" title="先修正網址" actions={<Button primary blocked="標示紅框的欄位要先修正">檢查網址</Button>} />
        <QuietCard title="目前沒有要你決定的事"><p>需要你確認時，會出現在這裡。</p></QuietCard>
      </>}>
      <PageHead title="共用元件" tag={<Tag tone="draft">AI 模擬</Tag>} sub="契約測試假資料" actions={<Button icon="edit" onClick={() => setOpen("long")}>開啟長對話框</Button>} />
      <Card title="狀態標籤" tag={<Tag tone="draft">草稿・第 1 版</Tag>} actions="固定 6 位，可逐一修改">
        <div className="row">{STATUSES.map((status) => <StatusTag key={status} status={status} />)}</div>
      </Card>
      <Card title="提示與狀態">
        <Notice tone="ok" title="成功提示"><p>說明文字</p></Notice>
        <Notice tone="warn" title="提醒"><p>說明文字</p></Notice>
        <Notice tone="bad" title="錯誤"><p>說明文字</p></Notice>
        <div className="stack"><Working title="正在設計 6 位人設">可能需要幾分鐘。可以離開這頁，完成後會保存在這裡。</Working><Loading /><Empty title="還沒有專案">準備好網址和幾句簡介。</Empty></div>
      </Card>
      <Card title="表單" number={1}>
        <div className="stack">
          <TextField label="網址" hint="測試瀏覽器要能開啟" defaultValue="library.example" error="網址要以 http:// 或 https:// 開頭。" />
          <TextArea label="簡介" hint="會送到 Claude API" defaultValue="契約測試假資料" />
          <Select label="先看哪裡"><option>先看主要內容</option><option>先用搜尋</option></Select>
          <Choice legend="操作經驗" look="pills" options={LEVELS} value={level} onChange={setLevel} />
          <Choice legend="原始碼與測試的網站" options={RELATIONS} value={relation} onChange={setRelation} />
          <div className="two"><Box title="小卡"><p>內容</p></Box><Box title="小卡"><p>內容</p></Box></div>
        </div>
      </Card>
      {open === "confirm" && <ConfirmDialog title="要重新產生嗎？" confirm="重新產生" onClose={close} onConfirm={close}><p>會取代目前版本。</p></ConfirmDialog>}
      {open === "long" && (
        <Dialog title="長對話框" size="large" onClose={close} footer={<><Button onClick={close}>取消</Button><Button primary onClick={close}>儲存</Button></>}>
          {Array.from({ length: 14 }, (_, i) => <TextField key={i} label={`欄位 ${i + 1}`} />)}
        </Dialog>
      )}
    </ProjectLayout>
  );
}
createRoot(document.getElementById("root")).render(<Gallery />);
