document.getElementById("current-pass").textContent = new URLSearchParams(location.search).get("pass") ?? "";
