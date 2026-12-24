const byId = (id) => document.getElementById(id);
const steps = [...document.querySelectorAll("[data-step]")];
let current = 0;

function show(index) {
  current = index;
  steps.forEach((step, i) => { step.hidden = i !== index; });
  byId("missing").hidden = true;
  byId("previous").hidden = index === 0;
  byId("next").textContent = index === 3 ? "確認送出" : "繼續";
  byId("progress").textContent = `第 ${index + 1} 步，共 4 步`;
  byId("progress").hidden = index === 4;
  byId("actions").hidden = index === 4;
}

byId("next").addEventListener("click", () => {
  if (current === 2) {
    const person = byId("person").value.trim();
    const phone = byId("phone").value.trim();
    if (!person || !phone) {
      byId("missing").hidden = false;
      return;
    }
    byId("check-people").textContent = `參加人數：${byId("people").value} 人`;
    byId("check-slot").textContent = `參加場次：${document.querySelector("[name=slot]:checked").value}`;
    byId("check-contact").textContent = `聯絡方式：${person}，${phone}`;
  }
  show(current + 1);
});
byId("previous").addEventListener("click", () => show(current - 1));
