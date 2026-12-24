const dialog = document.getElementById("card-dialog");
const pageData = JSON.parse(document.getElementById("page-data").textContent);

document.body.dataset.hours = pageData.openingHours;
document.getElementById("card-button").addEventListener("click", () => dialog.showModal());
document.getElementById("card-close").addEventListener("click", () => dialog.close());
console.info("hours", "KQ7X-15");
