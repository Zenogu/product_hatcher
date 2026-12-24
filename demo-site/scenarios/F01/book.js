const book = books.find((item) => item.id === new URLSearchParams(location.search).get("id"));
const article = document.getElementById("book");

function add(parent, tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  parent.append(element);
  return element;
}

if (book) {
  document.title = `${book.title}｜青禾社區圖書館`;
  add(article, "div", book.title, "cover");
  const detail = add(article, "div", "");
  add(detail, "h1", book.title);
  add(detail, "p", `作者：${book.author}`);
  add(detail, "p", `索書號：${book.call}`);
  add(detail, "h2", "內容簡介");
  add(detail, "p", book.intro);
} else {
  add(article, "p", "找不到這本書。");
}
