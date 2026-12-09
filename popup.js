const BACKEND_URL = "https://dda-boobking-assistant-backend.onrender.com";

const toggleBtn = document.getElementById("toggleBtn");
const resetBtn = document.getElementById("resetBtn");
const saveFilterBtn = document.getElementById("saveFilterBtn");
const flatFilterInput = document.getElementById("flatFilterInput");
const filterHint = document.getElementById("filterHint");

const authTabsBox = document.getElementById("authTabsBox");
const tabLoginBtn = document.getElementById("tabLoginBtn");
const tabRegisterBtn = document.getElementById("tabRegisterBtn");

const loginForm = document.getElementById("loginForm");
const loginEmailInput = document.getElementById("loginEmailInput");
const loginPasswordInput = document.getElementById("loginPasswordInput");

const registerForm = document.getElementById("registerForm");
const registerNameInput = document.getElementById("registerNameInput");
const registerEmailInput = document.getElementById("registerEmailInput");
const registerPasswordInput = document.getElementById("registerPasswordInput");

const loggedInBox = document.getElementById("loggedInBox");
const checkPermBtn = document.getElementById("checkPermBtn");
const logoutBtn = document.getElementById("logoutBtn");
const userSummary = document.getElementById("userSummary");
const authHint = document.getElementById("authHint");

const modeBadge = document.getElementById("modeBadge");
const mainProcess = document.getElementById("mainProcess");
const detailProcess = document.getElementById("detailProcess");
const stepInfo = document.getElementById("stepInfo");

let activeAuthTab = "login";

function switchAuthTab(tabName) {
  activeAuthTab = tabName === "register" ? "register" : "login";
  authHint.textContent = "";

  if (activeAuthTab === "login") {
    tabLoginBtn.classList.add("active");
    tabRegisterBtn.classList.remove("active");
    loginForm.style.display = "block";
    registerForm.style.display = "none";
  } else {
    tabRegisterBtn.classList.add("active");
    tabLoginBtn.classList.remove("active");
    registerForm.style.display = "block";
    loginForm.style.display = "none";
  }
}

tabLoginBtn.addEventListener("click", () => switchAuthTab("login"));
tabRegisterBtn.addEventListener("click", () => switchAuthTab("register"));

function getUserFilterKey(user) {
  return user && user.id ? `flatFilter_${user.id}` : "flatFilter_guest";
}

function renderState(state) {
  const isOn = Boolean(state.assistantEnabled);
  modeBadge.textContent = isOn ? "ON" : "OFF";
  modeBadge.className = isOn ? "badge on" : "badge";

  toggleBtn.textContent = isOn ? "Turn OFF Assistant" : "Turn ON Assistant";
  toggleBtn.className = isOn ? "toggle-btn on" : "toggle-btn";

  if (!isOn) {
    mainProcess.textContent = "Assistant OFF";
    detailProcess.textContent = state.detailMessage || "Click 'Turn ON Assistant' on booking page.";
  } else {
    mainProcess.textContent = state.processState || "Processing for next step";
    detailProcess.textContent = state.detailMessage || "Monitoring page elements...";
  }

  stepInfo.textContent = `Current Step: ${state.currentStep || 1} / 2`;

  if (state.authToken && state.authUser) {
    authTabsBox.style.display = "none";
    loggedInBox.style.display = "block";
    userSummary.textContent = `${state.authUser.email} | Status: ${state.authUser.status}`;
  } else {
    authTabsBox.style.display = "block";
    loggedInBox.style.display = "none";
    userSummary.textContent = "";
  }
}

function loadState() {
  chrome.storage.local.get(
    [
      "assistantEnabled",
      "processState",
      "detailMessage",
      "currentStep",
      "flatFilter",
      "authToken",
      "authUser"
    ],
    (data) => {
      renderState(data || {});

      const perUserKey = getUserFilterKey(data?.authUser);
      chrome.storage.local.get([perUserKey], (perUserData) => {
        const effectiveFilter =
          perUserData[perUserKey] !== undefined
            ? perUserData[perUserKey]
            : (data?.flatFilter || "");

        if (document.activeElement !== flatFilterInput) {
          flatFilterInput.value = effectiveFilter;
        }
      });
    }
  );
}

saveFilterBtn.addEventListener("click", async () => {
  const flatFilter = flatFilterInput.value.trim();
  const { authToken, authUser } = await chrome.storage.local.get(["authToken", "authUser"]);
  const perUserKey = getUserFilterKey(authUser);

  await chrome.storage.local.set({
    flatFilter,
    [perUserKey]: flatFilter
  });

  if (authToken) {
    try {
      await fetch(`${BACKEND_URL}/api/me/filter`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`
        },
        body: JSON.stringify({ flatFilter })
      });
    } catch (_) {}
  }

  filterHint.style.color = "#059669";
  filterHint.textContent = flatFilter
    ? `Saved locally for user: ${flatFilter}`
    : "Filter cleared (All flats).";
  setTimeout(() => {
    filterHint.textContent = "";
  }, 2000);
});

registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authHint.textContent = "";

  try {
    const res = await fetch(`${BACKEND_URL}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: registerNameInput.value.trim(),
        email: registerEmailInput.value.trim(),
        password: registerPasswordInput.value
      })
    });
    const data = await res.json().catch(() => ({}));
    authHint.style.color = res.ok ? "#059669" : "#dc2626";
    authHint.textContent = data.message || (res.ok ? "Registered." : "Registration failed.");

    if (res.ok) {
      loginEmailInput.value = registerEmailInput.value.trim();
      registerNameInput.value = "";
      registerEmailInput.value = "";
      registerPasswordInput.value = "";
      switchAuthTab("login");
      authHint.style.color = "#059669";
      authHint.textContent = data.message || "Registered. Wait for Admin approval, then Login.";
    }
  } catch {
    authHint.style.color = "#dc2626";
    authHint.textContent = "Network error contacting backend.";
  }
});

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  authHint.textContent = "";

  try {
    const res = await fetch(`${BACKEND_URL}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: loginEmailInput.value.trim(),
        password: loginPasswordInput.value
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      authHint.style.color = "#dc2626";
      authHint.textContent = data.message || "Login failed.";
      return;
    }

    const loginKey = getUserFilterKey(data.user);
    const existingLocal = await chrome.storage.local.get([loginKey]);
    const chosenFilter =
      existingLocal[loginKey] !== undefined
        ? existingLocal[loginKey]
        : (data.user.flatFilter || "");

    await chrome.storage.local.set({
      backendUrl: BACKEND_URL,
      authToken: data.token,
      authUser: data.user,
      flatFilter: chosenFilter,
      [loginKey]: chosenFilter
    });

    loginPasswordInput.value = "";
    authHint.style.color = "#059669";
    authHint.textContent = `Logged in (${data.user.status})`;
    loadState();
  } catch {
    authHint.style.color = "#dc2626";
    authHint.textContent = "Network error during login.";
  }
});

checkPermBtn.addEventListener("click", async () => {
  const { authToken, authUser } = await chrome.storage.local.get(["authToken", "authUser"]);
  if (!authToken) return;

  try {
    const res = await fetch(`${BACKEND_URL}/api/me/permission`, {
      headers: { Authorization: `Bearer ${authToken}` }
    });
    const data = await res.json().catch(() => ({}));
    const updatedUser = { ...(authUser || {}), status: data.status || "pending" };
    const perUserKey = getUserFilterKey(updatedUser);
    const existingLocal = await chrome.storage.local.get([perUserKey]);
    const effectiveFilter =
      existingLocal[perUserKey] !== undefined
        ? existingLocal[perUserKey]
        : (data.flatFilter ?? "");

    await chrome.storage.local.set({
      authUser: updatedUser,
      flatFilter: effectiveFilter,
      [perUserKey]: effectiveFilter
    });

    authHint.style.color = data.allowed ? "#059669" : "#dc2626";
    authHint.textContent = data.message || "";
    loadState();
  } catch {
    authHint.style.color = "#dc2626";
    authHint.textContent = "Could not verify permission.";
  }
});

logoutBtn.addEventListener("click", async () => {
  await chrome.storage.local.remove(["authToken", "authUser", "flatFilter"]);
  await chrome.storage.local.set({ assistantEnabled: false, processState: "Assistant OFF" });
  authHint.style.color = "#374151";
  authHint.textContent = "Logged out.";
  switchAuthTab("login");
  loadState();
});

toggleBtn.addEventListener("click", async () => {
  const state = await chrome.storage.local.get(["assistantEnabled", "authToken"]);
  const currentlyOn = Boolean(state.assistantEnabled);

  if (currentlyOn) {
    await chrome.storage.local.set({
      assistantEnabled: false,
      currentStep: 1,
      processState: "Assistant OFF",
      detailMessage: "Stopped by user."
    });
    loadState();
    return;
  }

  if (!state.authToken) {
    authHint.style.color = "#dc2626";
    authHint.textContent = "Login required before turning ON.";
    return;
  }

  try {
    const res = await fetch(`${BACKEND_URL}/api/me/permission`, {
      headers: { Authorization: `Bearer ${state.authToken}` }
    });
    const perm = await res.json().catch(() => ({}));
    if (!res.ok || !perm.allowed) {
      authHint.style.color = "#dc2626";
      authHint.textContent = perm.message || "Not permitted by Admin.";
      return;
    }

    await chrome.storage.local.set({
      backendUrl: BACKEND_URL,
      assistantEnabled: true,
      currentStep: 1,
      processState: "Processing for next step",
      detailMessage: "Permission verified. Starting Step 1..."
    });
    loadState();

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]?.id) {
        chrome.tabs.sendMessage(tabs[0].id, { type: "STATE_UPDATED" }).catch(() => {});
      }
    });
  } catch {
    authHint.style.color = "#dc2626";
    authHint.textContent = "Permission server unreachable.";
  }
});

resetBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({
    currentStep: 1,
    processState: "Processing for next step",
    detailMessage: "Step counter reset to 1."
  });
  loadState();
});

chrome.storage.onChanged.addListener(() => {
  loadState();
});

loadState();
setInterval(loadState, 600);