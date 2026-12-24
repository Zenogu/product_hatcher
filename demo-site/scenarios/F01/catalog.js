const keyword = (new URLSearchParams(location.search).get("q") ?? "").trim();
const results = document.getElementById("results");
document.getElementById("keyword").value = keyword;

if (keyword) {
  const found = books.filter((book) => book.title.includes(keyword) || book.author.includes(keyword));
  const summary = document.createElement("p");
  summary.textContent = found.length ? `找到 ${found.length} 本` : `沒有找到「${keyword}」，換個字試試看。`;
  results.append(summary);
  for (const book of found) {
    const link = document.createElement("a");
    link.className = "result";
    link.href = `book.html?id=${book.id}`;
    link.textContent = book.title;
    const author = document.createElement("small");
    author.textContent = `${book.author}　索書號 ${book.call}`;
    link.append(author);
    results.append(link);
  }
}
