const branches = {
  central: { name: "中央總館", address: "青禾鎮中央路 12 號" },
  east: { name: "東區分館", address: "青禾鎮東興街 88 號" },
  west: { name: "西區分館", address: "青禾鎮河堤路 35 號" },
};

const branchSelect = document.getElementById("branch");
const branchInfo = document.getElementById("branch-info");
const nextButton = document.getElementById("next-button");
const backButton = document.getElementById("back-button");
const submitButton = document.getElementById("submit-button");
const panels = ["choose-panel", "review-panel", "done-panel"].map((id) => document.getElementById(id));

function showPanel(id) {
  for (const panel of panels) panel.hidden = panel.id !== id;
}

function showBranch() {
  const branch = branches[branchSelect.value];
  branchInfo.textContent = branch ? `${branch.name}：${branch.address}` : "選擇分館後，這裡會顯示地址。";
}

function showReview() {
  const branch = branches[branchSelect.value];
  if (!branch) {
    branchInfo.textContent = "請先選擇取書分館。";
    return;
  }
  document.getElementById("review-branch").textContent = branch.name;
  showPanel("review-panel");
}

branchSelect?.addEventListener("change", showBranch);
nextButton?.addEventListener("click", showReview);
backButton?.addEventListener("click", () => showPanel("choose-panel"));
submitButton?.addEventListener("click", () => showPanel("done-panel"));
