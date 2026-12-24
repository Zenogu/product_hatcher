const box = document.getElementById("orders");

function line(text, className) {
  const element = document.createElement("p");
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

const response = fetch("orders.json").then((result) => result.json());
response.then(({ access, orders }) => {
  if (access === "denied") return box.replaceChildren(line("這個帳號沒有查詢訂單的權限。", "alert"));
  if (!orders.length) return box.replaceChildren(line("目前沒有訂單。"), line("訂購商品後，就能在這裡看到處理進度。", "muted"));
  box.replaceChildren(...orders.map((order) => {
    const row = document.createElement("div");
    row.className = "order";
    for (const text of [`訂單 ${order.number}`, order.item, order.status]) {
      const cell = document.createElement("span");
      cell.textContent = text;
      row.append(cell);
    }
    return row;
  }));
}).catch(() => box.replaceChildren(line("訂單讀取失敗，請稍後再試。", "alert")));
