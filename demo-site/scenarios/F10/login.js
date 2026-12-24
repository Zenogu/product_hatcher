if (new URLSearchParams(location.search).has("failed")) {
  const message = document.getElementById("login-message");
  message.textContent = "帳號或密碼不正確，請重新輸入。";
  message.className = "alert";
}
