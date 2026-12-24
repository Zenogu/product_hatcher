const board = document.getElementById("board");
const pen = board.getContext("2d");
const count = document.getElementById("count");

function draw() {
  pen.fillStyle = "#e4efe2";
  pen.fillRect(0, 0, 600, 460);
  pen.fillStyle = "#8fc1cc";
  pen.beginPath();
  pen.ellipse(180, 170, 110, 70, 0, 0, Math.PI * 2);
  pen.fill();
  pen.strokeStyle = "#b99a6b";
  pen.lineWidth = 8;
  pen.beginPath();
  pen.moveTo(40, 400);
  pen.bezierCurveTo(200, 260, 380, 420, 560, 80);
  pen.stroke();
}

board.addEventListener("click", (event) => {
  pen.fillStyle = "#c2452d";
  pen.beginPath();
  pen.arc(event.offsetX, event.offsetY, 9, 0, Math.PI * 2);
  pen.fill();
});
document.getElementById("clear").addEventListener("click", () => {
  draw();
  count.textContent = "標記已清除";
});
draw();
