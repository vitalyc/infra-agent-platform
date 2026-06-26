(function () {
  const form = document.getElementById("loginForm");
  const usernameInput = document.getElementById("username");
  const passwordInput = document.getElementById("password");
  const loginBtn = document.getElementById("loginBtn");
  const errorBox = document.getElementById("errorBox");
  const infoBox = document.getElementById("infoBox");

  function showError(message) {
    errorBox.textContent = message || "Login failed";
    errorBox.classList.remove("d-none");
  }

  function clearError() {
    errorBox.textContent = "";
    errorBox.classList.add("d-none");
  }

  async function checkExistingSession() {
    try {
      const res = await fetch("/auth/me", { credentials: "include" });
      if (res.ok) {
        window.location.href = "/portal/";
        return;
      }
      infoBox.textContent = "Please sign in.";
    } catch {
      infoBox.textContent = "Unable to reach auth service.";
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError();
    const username = (usernameInput.value || "").trim();
    const password = passwordInput.value || "";
    if (!username || !password) {
      showError("Username and password are required.");
      return;
    }

    loginBtn.disabled = true;
    loginBtn.textContent = "Signing in...";
    try {
      const res = await fetch("/auth/login", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      let payload = {};
      try {
        payload = await res.json();
      } catch {
        payload = {};
      }
      if (!res.ok) {
        showError(payload.error || ("HTTP " + res.status));
        return;
      }
      window.location.href = "/portal/";
    } catch (err) {
      showError(err && err.message ? err.message : "Network error");
    } finally {
      loginBtn.disabled = false;
      loginBtn.textContent = "Login";
      passwordInput.value = "";
    }
  });

  checkExistingSession();
})();
