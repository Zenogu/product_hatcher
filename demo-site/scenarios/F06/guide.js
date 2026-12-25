const byId = (id) => document.getElementById(id);
const menu = byId("menu");
const menuButton = byId("menu-button");
const captions = ["清晨的鏡湖", "黃昏的鏡湖"];
let photo = 0;

function toggleMenu(open) {
  menu.hidden = !open;
  menuButton.setAttribute("aria-expanded", String(open));
}

menuButton.addEventListener("click", () => toggleMenu(menu.hidden));
for (const item of menu.querySelectorAll("[data-go]")) {
  item.addEventListener("click", () => {
    toggleMenu(false);
    window.scrollTo(0, byId(item.dataset.go).offsetTop - 72);
  });
}

byId("photo-button").addEventListener("click", () => byId("photos").showModal());
byId("photo-close").addEventListener("click", () => byId("photos").close());
byId("photo-next").addEventListener("click", () => {
  photo = (photo + 1) % captions.length;
  byId("photo-text").textContent = captions[photo];
});

byId("plan-button").addEventListener("click", () => {
  byId("plan").textContent = "我的行程：竹林步道";
});
