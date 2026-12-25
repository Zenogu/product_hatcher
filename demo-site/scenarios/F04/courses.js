const box = document.getElementById("courses");

function load() {
  box.innerHTML = "<p>課程載入中…</p>";
  fetch("courses.json")
    .then((response) => {
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    })
    .then((courses) => {
      const list = document.createElement("ul");
      list.className = "plain-list";
      for (const course of courses) {
        const item = document.createElement("li");
        item.textContent = `${course.time}　${course.name}（${course.teacher}）`;
        list.append(item);
      }
      box.replaceChildren(list);
    })
    .catch(() => {
      box.innerHTML = '<p class="alert">課程讀取失敗，請稍後再試。</p><button class="button" type="button">重新載入</button>';
      box.querySelector("button").addEventListener("click", load);
    });
}

load();
