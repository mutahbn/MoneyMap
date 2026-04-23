const SESSION_KEY = "moneymap-session-v1";
const DATA_KEY_PREFIX = "moneymap-data-v1:";
const API_BASE_KEY = "moneymap-api-base";

let authMode = "signup";
let state = null;
let pendingSyncTimer = null;
let pendingLoginEmail = "";
let editingTxId = null;
let coachSending = false;
let coachHistoryLoaded = false;
let coachStickToBottom = true;
let coachSavedScrollTop = 0;

function newUserState(displayName) {
  const name = displayName?.trim() || "there";
  return {
    onboardingComplete: false,
    profile: {
      name,
      personality: "Optimizer",
      monthlyIncome: 0,
      monthlyBudget: 0
    },
    goals: [],
    transactions: [],
    subscriptions: [],
    debts: [],
    hustle: { monthlyIncome: 0, hours: 0, streams: [] },
    streak: { current: 0, best: 0 },
    coach: {
      messages: [
        {
          id: "m1",
          role: "ai",
          text: `Hi ${name}! Complete onboarding to personalise your coach, then we will build your dashboard together.`
        }
      ],
      actionQueue: []
    },
    debtExtraPayment: 0,
    debtStrategy: "avalanche",
    route: "onboard"
  };
}

function getSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || !s.userId || !s.accessToken || !s.refreshToken) return null;
    return s;
  } catch {
    return null;
  }
}

function setSession(session) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function dataKeyFor(userId) {
  return `${DATA_KEY_PREFIX}${userId}`;
}

function getApiBase() {
  if (window.MONEYMAP_API_BASE) return window.MONEYMAP_API_BASE;
  if (location.protocol === "http:" || location.protocol === "https:") {
    return `${location.origin}/api`;
  }
  return localStorage.getItem(API_BASE_KEY) || "http://127.0.0.1:4000/api";
}

async function apiFetch(path, options = {}) {
  const session = getSession();
  const { __skipRefresh, headers: customHeaders, ...fetchOptions } = options;
  const headers = {
    "Content-Type": "application/json",
    ...(customHeaders || {})
  };
  if (session?.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;

  const res = await fetch(`${getApiBase()}${path}`, {
    ...fetchOptions,
    headers
  });
  if (res.status === 401 && session?.refreshToken && !__skipRefresh) {
    const refreshed = await refreshAccessToken(session.refreshToken);
    if (refreshed) {
      return apiFetch(path, { ...options, __skipRefresh: true });
    }
  }
  return res;
}

async function apiRequest(path, options = {}) {
  const res = await apiFetch(path, options);
  const isJson = (res.headers.get("content-type") || "").includes("application/json");
  const payload = isJson ? await res.json() : {};
  if (!res.ok) {
    throw new Error(payload.error || `Request failed (${res.status})`);
  }
  return payload;
}

async function refreshAccessToken(refreshToken) {
  try {
    const res = await fetch(`${getApiBase()}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken })
    });
    const isJson = (res.headers.get("content-type") || "").includes("application/json");
    const payload = isJson ? await res.json() : {};
    if (!res.ok || !payload?.session) {
      clearSession();
      return false;
    }
    setSession(payload.session);
    return true;
  } catch {
    clearSession();
    return false;
  }
}

function loadUserState(userId) {
  const raw = localStorage.getItem(dataKeyFor(userId));
  const session = getSession();
  const nm = session?.name || "there";
  if (!raw) return newUserState(nm);
  try {
    const parsed = JSON.parse(raw);
    const base = newUserState(nm);
    return {
      ...base,
      ...parsed,
      profile: { ...base.profile, ...(parsed.profile || {}) },
      hustle: { ...base.hustle, ...(parsed.hustle || {}) },
      streak: { ...base.streak, ...(parsed.streak || {}) },
      coach: parsed.coach?.messages
        ? {
            ...base.coach,
            ...parsed.coach,
            actionQueue: Array.isArray(parsed.coach?.actionQueue) ? parsed.coach.actionQueue : []
          }
        : base.coach
    };
  } catch {
    return newUserState(nm);
  }
}

function hydrateState() {
  const session = getSession();
  state = session ? loadUserState(session.userId) : null;
}

function saveState() {
  const session = getSession();
  if (!session || !state) return;
  localStorage.setItem(dataKeyFor(session.userId), JSON.stringify(state));
  scheduleRemoteSync();
}

function scheduleRemoteSync() {
  if (pendingSyncTimer) clearTimeout(pendingSyncTimer);
  pendingSyncTimer = setTimeout(async () => {
    pendingSyncTimer = null;
    const session = getSession();
    if (!session || !state) return;
    try {
      await apiRequest("/state", {
        method: "PUT",
        body: JSON.stringify({ state })
      });
    } catch {
      // Keep local cache as fallback; next save will retry.
    }
  }, 350);
}

async function refreshStateFromBackend() {
  try {
    const session = getSession();
    if (!session) return;
    const payload = await apiRequest("/state");
    if (payload?.state) {
      state = {
        ...newUserState(session.name || "there"),
        ...payload.state
      };
      localStorage.setItem(dataKeyFor(session.userId), JSON.stringify(state));
      render();
    }
  } catch {
    // Keep local state if backend request fails.
  }
}

const appView = document.getElementById("appView");
const navEl = document.getElementById("mainNav");
const subTitle = document.getElementById("subTitle");

document.getElementById("resetBtn").addEventListener("click", () => {
  if (!getSession()) return;
  if (!window.confirm("Reset this account's MoneyMap data to a fresh start?")) return;
  state = newUserState(getSession()?.name || "there");
  saveState();
  addToast("Data reset. Continue with onboarding.");
  render();
});

const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    const session = getSession();
    if (session?.refreshToken) {
      try {
        await fetch(`${getApiBase()}/auth/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken: session.refreshToken })
        });
      } catch {
        // local clear still happens
      }
    }
    saveState();
    state = null;
    clearSession();
    coachHistoryLoaded = false;
    coachSending = false;
    authMode = "signup";
    render();
  });
}

const navItems = [
  { id: "home", label: "Home" },
  { id: "spend", label: "Spending" },
  { id: "goals", label: "Goals" },
  { id: "hustle", label: "Hustle" },
  { id: "coach", label: "Coach" }
];

const modules = [
  { id: "onboard", label: "Onboarding" },
  { id: "home", label: "Home" },
  { id: "spend", label: "Spending" },
  { id: "subs", label: "Subscriptions" },
  { id: "goals", label: "Goals" },
  { id: "debt", label: "Debt" },
  { id: "hustle", label: "Hustle" },
  { id: "coach", label: "Coach" }
];

hydrateState();
render();
if (getSession()) {
  refreshStateFromBackend();
}

function updateChrome() {
  const loggedIn = !!getSession();
  const actions = document.querySelector(".topbar-actions");
  if (actions) actions.style.display = loggedIn ? "flex" : "none";
  const mainTitle = document.querySelector(".topbar h1");
  if (mainTitle) mainTitle.textContent = loggedIn ? "MoneyMap AI" : "MoneyMap AI";
}

function money(num) {
  const sign = num < 0 ? "-" : "";
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;");
}

function getSpend() {
  return state.transactions.filter((t) => t.amount < 0).reduce((sum, t) => sum + Math.abs(t.amount), 0);
}

function getIncome() {
  const txIncome = state.transactions.filter((t) => t.amount > 0).reduce((sum, t) => sum + t.amount, 0);
  return txIncome + state.hustle.monthlyIncome;
}

function getCategorySpend() {
  const map = {};
  state.transactions.forEach((tx) => {
    if (tx.amount >= 0) return;
    map[tx.category] = (map[tx.category] || 0) + Math.abs(tx.amount);
  });
  return Object.entries(map).sort((a, b) => b[1] - a[1]);
}

function getHealthScore() {
  if (
    state.transactions.length === 0 &&
    state.goals.length === 0 &&
    state.subscriptions.length === 0 &&
    state.debts.length === 0
  ) {
    return null;
  }
  const income = Math.max(1, state.profile.monthlyIncome);
  const spendRatio = Math.max(0, 1 - getSpend() / income);
  const debtTotal = state.debts.reduce((sum, d) => sum + d.balance, 0);
  const debtRatio = Math.max(0, 1 - debtTotal / (income * 12));
  const dormant = state.subscriptions.filter((s) => s.usedDaysAgo >= 14 && s.status === "active").length;
  const subEfficiency = Math.max(0, 1 - dormant / Math.max(1, state.subscriptions.length));
  const goalsSaved = state.goals.reduce((sum, g) => sum + g.saved, 0);
  const goalsTarget = state.goals.reduce((sum, g) => sum + g.target, 0);
  const trend = goalsSaved / Math.max(1, goalsTarget);

  const raw =
    spendRatio * 0.25 +
    debtRatio * 0.25 +
    subEfficiency * 0.15 +
    trend * 0.2 +
    Math.min(1, goalsSaved / Math.max(1, state.profile.monthlyIncome * 2)) * 0.15;
  return Math.round(300 + raw * 550);
}

function scoreBadge(score) {
  if (score < 450) return ["Building", "amber"];
  if (score < 620) return ["Steady", "blue"];
  if (score < 740) return ["Thriving", "green"];
  return ["Excellent", "green"];
}

function aiInsight() {
  const foodSpend = state.transactions
    .filter((t) => t.category.toLowerCase().includes("food") && t.amount < 0)
    .reduce((sum, t) => sum + Math.abs(t.amount), 0);
  if (foodSpend > 200) {
    return {
      text: `You spent ${money(foodSpend)} on food this cycle. Move $120 to Emergency Fund now to stay on track.`,
      action: "Move $120"
    };
  }
  const dormant = state.subscriptions.filter((s) => s.usedDaysAgo >= 14 && s.status === "active");
  if (dormant.length) {
    const save = dormant.reduce((s, d) => s + d.monthlyCost, 0);
    return {
      text: `${dormant.length} subscriptions are dormant. Pausing them saves ${money(save)} per month.`,
      action: "Pause dormant"
    };
  }
  return {
    text: "Nice momentum. Add one no-spend challenge this weekend to keep your streak alive.",
    action: "Start challenge"
  };
}

function addToast(message) {
  const node = document.getElementById("toastTemplate").content.firstElementChild.cloneNode(true);
  node.textContent = message;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 2300);
}

function setRoute(route) {
  if (route !== "spend") editingTxId = null;
  if (route !== "coach") coachSending = false;
  if (route === "coach") {
    coachStickToBottom = true;
    coachSavedScrollTop = 0;
  }
  state.route = route;
  saveState();
  render();
}

function render() {
  updateChrome();
  if (!getSession()) {
    coachHistoryLoaded = false;
    coachSending = false;
    navEl.innerHTML = "";
    navEl.style.display = "none";
    appView.classList.add("auth-full");
    renderAuth();
    bindAuthEvents();
    return;
  }

  navEl.style.display = "";
  appView.classList.remove("auth-full");
  if (!state) state = loadUserState(getSession().userId);
  if (state.onboardingComplete && state.route === "onboard") state.route = "home";

  if (!state.onboardingComplete && state.route !== "onboard") state.route = "onboard";
  renderNav();

  const renderer = {
    onboard: renderOnboarding,
    home: renderHome,
    spend: renderSpending,
    subs: renderSubscriptions,
    goals: renderGoals,
    debt: renderDebt,
    hustle: renderHustle,
    coach: renderCoach
  }[state.route];

  if (state.route === "coach") captureCoachScrollState();
  renderer();
  bindEvents();
}

function renderAuth() {
  const signup = authMode === "signup";
  subTitle.textContent = signup ? "Create an account before you sign in" : "Sign in with your email and password";
  appView.innerHTML = `
    <section class="screen auth-screen">
      <div class="auth-brand">
        <img class="auth-logo" src="./MoneyMap AI.png" alt="MoneyMap AI logo" />
        <h2 class="title auth-title">MoneyMap AI</h2>
        <p class="sub auth-tagline">Spend smarter. Save faster. Earn more.</p>
      </div>
      <div class="auth-tabs" role="tablist">
        <button type="button" role="tab" class="auth-tab ${signup ? "active" : ""}" data-auth-tab="signup" aria-selected="${signup}">Sign up</button>
        <button type="button" role="tab" class="auth-tab ${!signup ? "active" : ""}" data-auth-tab="login" aria-selected="${!signup}">Log in</button>
      </div>
      ${
        signup
          ? `<form id="signupForm" class="auth-form" autocomplete="on">
        <label class="field-label" for="suName">Full name</label>
        <input class="input" id="suName" name="name" type="text" autocomplete="name" required minlength="2" placeholder="Alex Rivera" />
        <label class="field-label" for="suEmail">Email</label>
        <input class="input" id="suEmail" name="email" type="email" autocomplete="email" required placeholder="you@email.com" />
        <label class="field-label" for="suPassword">Password</label>
        <input class="input" id="suPassword" name="password" type="password" autocomplete="new-password" required minlength="8" placeholder="At least 8 characters" />
        <label class="field-label" for="suPassword2">Confirm password</label>
        <input class="input" id="suPassword2" name="password2" type="password" autocomplete="new-password" required minlength="8" placeholder="Repeat password" />
        <button type="submit" class="btn primary auth-submit">Create account</button>
        <p class="auth-foot">Already have an account? <button type="button" class="link-btn" data-auth-tab="login">Log in</button></p>
      </form>`
          : `<form id="loginForm" class="auth-form" autocomplete="on">
        <label class="field-label" for="liEmail">Email</label>
        <input class="input" id="liEmail" name="email" type="email" autocomplete="username" required placeholder="you@email.com" value="${escapeAttr(
          pendingLoginEmail
        )}" />
        <label class="field-label" for="liPassword">Password</label>
        <input class="input" id="liPassword" name="password" type="password" autocomplete="current-password" required placeholder="Your password" />
        <button type="submit" class="btn primary auth-submit">Sign in</button>
        <p class="auth-foot">New here? <button type="button" class="link-btn" data-auth-tab="signup">Create an account</button> first.</p>
      </form>`
      }
      <p class="auth-disclaimer">Demo mode: accounts are stored on this device only. This is not a regulated financial service.</p>
    </section>`;
}

function bindAuthEvents() {
  document.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      authMode = btn.dataset.authTab;
      render();
    });
  });

  const signupForm = document.getElementById("signupForm");
  if (signupForm) {
    signupForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("suName").value.trim();
      const email = document.getElementById("suEmail").value.trim().toLowerCase();
      const password = document.getElementById("suPassword").value;
      const password2 = document.getElementById("suPassword2").value;
      if (password.length < 8) {
        addToast("Password must be at least 8 characters.");
        return;
      }
      if (password !== password2) {
        addToast("Passwords do not match.");
        return;
      }
      try {
        await apiRequest("/auth/signup", {
          method: "POST",
          body: JSON.stringify({ name, email, password })
        });
        pendingLoginEmail = email;
        authMode = "login";
        addToast("Account created. Please sign in.");
        render();
      } catch (err) {
        addToast(err.message);
      }
    });
  }

  const loginForm = document.getElementById("loginForm");
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("liEmail").value.trim().toLowerCase();
      const password = document.getElementById("liPassword").value;
      try {
        const payload = await apiRequest("/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password })
        });
        setSession(payload.session);
        state = payload.state || loadUserState(payload.session.userId);
        state.route = state.onboardingComplete ? "home" : "onboard";
        coachHistoryLoaded = false;
        saveState();
        pendingLoginEmail = "";
        addToast(`Signed in as ${payload.session.email}`);
        render();
      } catch (err) {
        if (String(err.message || "").toLowerCase().includes("no account")) {
          authMode = "signup";
          render();
        }
        addToast(err.message);
      }
    });
  }
}

function renderNav() {
  navEl.innerHTML = navItems
    .map(
      (item) =>
        `<button data-route="${item.id}" class="nav-btn ${state.route === item.id ? "active" : ""}" ${
          !state.onboardingComplete ? "disabled" : ""
        }>${item.label}</button>`
    )
    .join("");
}

function renderModuleSwitcher() {
  if (!state.onboardingComplete) return "";
  return `<div class="module-switcher">${modules
    .map(
      (m) =>
        `<button data-route="${m.id}" class="${state.route === m.id ? "active" : ""}">${m.label}</button>`
    )
    .join("")}</div>`;
}

function renderOnboarding() {
  subTitle.textContent = "Conversational onboarding and setup";
  appView.innerHTML = `
    <section class="screen">
      <h2 class="title">Welcome to MoneyMap</h2>
      <p class="sub">3-5 minute setup powered by AI coaching.</p>
      <div class="card subtle">
        <div class="section-label">Step 1 · Profile</div>
        <div class="grid-2">
          <input class="input" id="nameInput" value="${escapeAttr(state.profile.name)}" placeholder="Name" />
          <div class="sub" style="display:flex;align-items:center;padding:8px 10px;border:1px solid #e2e8f0;border-radius:10px;background:#fff">
            Personality will be auto-detected below
          </div>
        </div>
      </div>
      <div class="card subtle">
        <div class="section-label">Step 2 · Money Personality Q&A</div>
        <p class="sub" style="margin-bottom:8px">Answer 3 quick questions. We will classify you as Saver, Spender, Avoider, or Optimizer.</p>
        <div class="qa-block">
          <div class="qa-q">1) You get paid and have extra cash. What do you do first?</div>
          <div class="qa-options">
            <label class="qa-option"><input type="radio" name="q1" value="Saver" checked> Move it to savings</label>
            <label class="qa-option"><input type="radio" name="q1" value="Spender"> Buy things I wanted</label>
            <label class="qa-option"><input type="radio" name="q1" value="Avoider"> Ignore it and decide later</label>
            <label class="qa-option"><input type="radio" name="q1" value="Optimizer"> Split across bills, goals, and savings</label>
          </div>
        </div>
        <div class="qa-block">
          <div class="qa-q">2) A surprise expense appears. Your usual reaction?</div>
          <div class="qa-options">
            <label class="qa-option"><input type="radio" name="q2" value="Saver" checked> Use emergency fund calmly</label>
            <label class="qa-option"><input type="radio" name="q2" value="Spender"> Use card and worry later</label>
            <label class="qa-option"><input type="radio" name="q2" value="Avoider"> Delay thinking about it</label>
            <label class="qa-option"><input type="radio" name="q2" value="Optimizer"> Rebalance budget and handle it</label>
          </div>
        </div>
        <div class="qa-block">
          <div class="qa-q">3) How do you track spending today?</div>
          <div class="qa-options">
            <label class="qa-option"><input type="radio" name="q3" value="Saver" checked> I check regularly</label>
            <label class="qa-option"><input type="radio" name="q3" value="Spender"> I mostly don't track</label>
            <label class="qa-option"><input type="radio" name="q3" value="Avoider"> I avoid looking at numbers</label>
            <label class="qa-option"><input type="radio" name="q3" value="Optimizer"> I track and optimize with tools</label>
          </div>
        </div>
      </div>
      <div class="card subtle">
        <div class="section-label">Step 3 · Income & Budget</div>
        <div class="grid-2">
          <input class="input" id="incomeInput" type="number" min="0" placeholder="Monthly income" value="${
            state.profile.monthlyIncome > 0 ? state.profile.monthlyIncome : ""
          }" />
          <input class="input" id="budgetInput" type="number" min="0" placeholder="Monthly budget" value="${
            state.profile.monthlyBudget > 0 ? state.profile.monthlyBudget : ""
          }" />
        </div>
      </div>
      <div class="card subtle">
        <div class="section-label">Step 4 · Goals</div>
        <p class="sub">Select up to 3 starter goals. You can add unlimited goals later.</p>
        <div class="row wrap" style="margin-top:8px">
          ${["Emergency Fund", "Pay Off Debt", "Vacation", "New Laptop", "Buy a Car", "Side Hustle Launch"]
            .map((g) => `<span class="badge blue">${g}</span>`)
            .join("")}
        </div>
      </div>
      <div class="row">
        <button id="completeOnboarding" class="btn primary">Complete Setup</button>
      </div>
    </section>`;
}

function renderHome() {
  subTitle.textContent = "Dashboard, score, streaks and AI insight";
  const score = getHealthScore();
  const [badgeText, badgeTone] = score === null ? ["Not enough data", "amber"] : scoreBadge(score);
  const insight = aiInsight();
  const net = getIncome() - getSpend();
  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <div class="row between">
        <div>
          <h2 class="title">Good morning, ${escapeHtml(state.profile.name)}</h2>
          <p class="sub">Your financial coach is tracking progress live.</p>
        </div>
        <span class="badge ${badgeTone}">${badgeText}</span>
      </div>
      <div class="card">
        <div class="row between">
          <div>
            <div class="sub">Financial Health Score</div>
            <div style="font-size:38px;font-weight:700;color:#1a56db">${score === null ? "--" : score}</div>
          </div>
          <div style="width:100px">
            <div class="sub">Score Goal</div>
            <div class="progress"><div style="width:${score === null ? 0 : Math.min(100, (score / 850) * 100)}%"></div></div>
          </div>
        </div>
      </div>
      <div class="kpi-grid">
        <div class="kpi"><div class="label">Income</div><div class="value" style="color:#10b981">${money(getIncome())}</div></div>
        <div class="kpi"><div class="label">Spend</div><div class="value" style="color:#ef4444">${money(getSpend())}</div></div>
        <div class="kpi"><div class="label">Net Cash Flow</div><div class="value">${money(net)}</div></div>
        <div class="kpi"><div class="label">Current Streak</div><div class="value">${state.streak.current} days</div></div>
      </div>
      <div class="card ai">
        <div class="section-label">AI Insight Of The Day</div>
        <p style="margin:0 0 8px;font-size:13px">${insight.text}</p>
        <button class="btn primary" data-ai-action="${insight.action}">${insight.action}</button>
      </div>
      <div class="section-label">Active Goals</div>
      ${state.goals
        .map((goal) => {
          const pct = Math.min(100, (goal.saved / goal.target) * 100);
          return `<div class="goal">
            <div class="row between">
              <div><strong>${goal.emoji} ${goal.name}</strong><div class="sub">${money(goal.saved)} / ${money(
            goal.target
          )}</div></div>
              <strong>${pct.toFixed(0)}%</strong>
            </div>
            <div class="progress" style="margin-top:8px"><div style="width:${pct}%;background:#1a56db"></div></div>
          </div>`;
        })
        .join("")}
      <div class="section-label">Recent Transactions</div>
      <div class="card">
        ${state.transactions
          .slice(-5)
          .reverse()
          .map(
            (tx) => `<div class="tx">
              <div class="icon">${tx.icon}</div>
              <div class="meta"><div class="name">${tx.merchant}</div><div class="cat">${tx.category}</div></div>
              <div class="amt ${tx.amount < 0 ? "negative" : "positive"}">${money(tx.amount)}</div>
            </div>`
          )
          .join("")}
      </div>
    </section>`;
}

function renderSpending() {
  subTitle.textContent = "Transactions, categories and budget nudges";
  const categories = getCategorySpend();
  const monthlyBudget = Math.max(1, state.profile.monthlyBudget);
  const editingTx = state.transactions.find((t) => t.id === editingTxId) || null;
  if (!editingTx && editingTxId) editingTxId = null;
  const txMerchantValue = editingTx ? editingTx.merchant : "";
  const txCategoryValue = editingTx ? editingTx.category : "Food";
  const txAmountValue = editingTx ? Math.abs(editingTx.amount) : "";
  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <h2 class="title">Spending Tracker</h2>
      <p class="sub">Real-time feed with AI categories and budget progress.</p>
      <div class="card">
        <div class="section-label">Quick Add Transaction</div>
        <div class="grid-2">
          <div>
            <div class="field-label">What did you buy?</div>
            <input id="txMerchant" class="input" placeholder="Example: Ice cream" value="${escapeAttr(txMerchantValue)}" />
          </div>
          <div>
            <div class="field-label">How much did it cost?</div>
            <input id="txAmount" class="input" type="number" step="0.01" placeholder="Example: 4.50" value="${txAmountValue}" />
          </div>
          <div>
            <div class="field-label">Category</div>
          <select id="txCategory" class="select">
            ${["Housing", "Food", "Transport", "Subscription", "Shopping", "Income", "Other"]
              .map((c) => `<option ${txCategoryValue === c ? "selected" : ""}>${c}</option>`)
              .join("")}
          </select>
          </div>
          <div style="display:flex;align-items:flex-end">
            <button id="addTx" class="btn primary">${editingTx ? "Save changes" : "Add"}</button>
          </div>
          ${
            editingTx
              ? `<div style="display:flex;align-items:flex-end">
            <button id="cancelTxEdit" class="btn ghost">Cancel edit</button>
          </div>`
              : ""
          }
        </div>
      </div>
      <div class="card">
        <div class="section-label">Log Additional Income</div>
        <div class="grid-2">
          <div>
            <div class="field-label">Income source</div>
            <input id="incomeSource" class="input" placeholder="Example: Gift from friend" />
          </div>
          <div>
            <div class="field-label">Amount received</div>
            <input id="incomeAmount" class="input" type="number" step="0.01" placeholder="Example: 50.00" />
          </div>
          <div style="display:flex;align-items:flex-end">
            <button id="addIncomeBtn" class="btn primary">Add income</button>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="row between"><strong>Budget Usage</strong><span>${money(getSpend())} / ${money(monthlyBudget)}</span></div>
        <div class="progress" style="margin-top:8px"><div style="width:${Math.min(100, (getSpend() / monthlyBudget) * 100)}%;background:${
    getSpend() > monthlyBudget ? "#ef4444" : "#f59e0b"
  }"></div></div>
      </div>
      <div class="section-label">By Category</div>
      <div class="card">
        ${categories
          .map(([cat, value]) => {
            const pct = Math.min(100, (value / monthlyBudget) * 100);
            return `<div style="margin-bottom:10px">
              <div class="row between"><span>${cat}</span><span>${money(value)}</span></div>
              <div class="progress"><div style="width:${pct}%;background:#1a56db"></div></div>
            </div>`;
          })
          .join("")}
      </div>
      <div class="section-label">Transactions</div>
      <div class="card">
        ${state.transactions
          .slice()
          .reverse()
          .map(
            (tx) => `<div class="tx">
            <div class="icon">${tx.icon}</div>
            <div class="meta"><div class="name">${tx.merchant}</div><div class="cat">${tx.category}</div></div>
            <div class="row" style="margin-left:auto;align-items:center;gap:8px">
              <div class="amt ${tx.amount < 0 ? "negative" : "positive"}">${money(tx.amount)}</div>
              <button class="btn ghost" data-edit-tx="${tx.id}" style="padding:5px 9px">Edit</button>
            </div>
          </div>`
          )
          .join("")}
      </div>
    </section>`;
}

function renderSubscriptions() {
  subTitle.textContent = "Recurring charge detection and optimization";
  const active = state.subscriptions.filter((s) => s.status === "active");
  const monthly = active.reduce((sum, s) => sum + s.monthlyCost, 0);
  const dormant = active.filter((s) => s.usedDaysAgo >= 14);
  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <h2 class="title">Subscriptions</h2>
      <p class="sub">${active.length} active · ${money(monthly)}/month · ${money(monthly * 12)}/year</p>
      <div class="card ai">
        <div class="section-label">AI Subscription Audit</div>
        <p style="margin:0">${dormant.length} dormant subscriptions found. Estimated savings: ${money(
    dormant.reduce((s, d) => s + d.monthlyCost, 0)
  )}/month.</p>
      </div>
      ${state.subscriptions
        .map(
          (sub) => `<div class="card">
            <div class="row between">
              <div><strong>${sub.name}</strong><div class="sub">${money(sub.monthlyCost)}/month · last used ${
            sub.usedDaysAgo
          } days ago</div></div>
              <span class="badge ${sub.status === "active" ? "green" : "amber"}">${sub.status}</span>
            </div>
            <div class="row" style="margin-top:8px">
              <button data-sub-toggle="${sub.id}" class="btn secondary">${
            sub.status === "active" ? "Pause" : "Activate"
          }</button>
              <button data-sub-cancel="${sub.id}" class="btn danger">Cancel</button>
            </div>
          </div>`
        )
        .join("")}
    </section>`;
}

function renderGoals() {
  subTitle.textContent = "Goal tracking and automated savings";
  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <h2 class="title">Savings Goals</h2>
      <p class="sub">Track progress and make one-tap contributions.</p>
      <div class="card">
        <div class="section-label">Create Goal</div>
        <div class="grid-2">
          <input id="goalName" class="input" placeholder="Goal name (e.g. Emergency Fund)" />
          <input id="goalTarget" class="input" type="number" min="1" placeholder="Target amount" />
          <input id="goalEmoji" class="input" maxlength="4" placeholder="Emoji (e.g. 🛡️)" />
          <button id="addGoalBtn" class="btn primary">Add Goal</button>
        </div>
      </div>
      ${
        state.goals.length === 0
          ? `<div class="card subtle"><p class="sub">No goals yet. Add your first goal above to start tracking progress.</p></div>`
          : ""
      }
      ${state.goals
        .map((goal) => {
          const pct = Math.min(100, (goal.saved / goal.target) * 100);
          return `<div class="goal">
            <div class="row between">
              <div><strong>${goal.emoji} ${goal.name}</strong><div class="sub">${money(goal.saved)} of ${money(
            goal.target
          )}</div></div>
              <strong>${pct.toFixed(0)}%</strong>
            </div>
            <div class="progress" style="margin:8px 0"><div style="width:${pct}%;background:#1a56db"></div></div>
            <div class="row">
              <input class="input" type="number" min="1" placeholder="Amount" id="goal-input-${goal.id}" />
              <button class="btn primary" data-goal-add="${goal.id}">Contribute</button>
            </div>
          </div>`;
        })
        .join("")}
      <div class="card subtle">
        <div class="section-label">Smart Save Rules</div>
        <div class="row wrap">
          <span class="badge green">Payday sweep: 10%</span>
          <span class="badge green">No-spend day: +$5 to Bali</span>
          <span class="badge amber">Round-ups: Paused</span>
        </div>
      </div>
    </section>`;
}

function renderDebt() {
  subTitle.textContent = "Debt dashboard and payoff simulation";
  const debts = state.debts || [];
  const total = debts.reduce((sum, d) => sum + d.balance, 0);
  const minimum = debts.reduce((sum, d) => sum + d.minPayment, 0);
  const extra = state.debtExtraPayment;
  const monthlyPay = minimum + extra;
  const weightedApr = debts.reduce((sum, d) => sum + d.apr * d.balance, 0) / Math.max(1, total);
  const estMonths =
    total > 0 ? Math.ceil(total / Math.max(1, monthlyPay - (weightedApr / 1200) * total * 0.35)) : 0;

  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <h2 class="title">Debt Planner</h2>
      <p class="sub">Total debt ${money(total)} · Minimum payments ${money(minimum)}/mo</p>
      <div class="card">
        <div class="section-label">Strategy</div>
        <div class="row wrap">
          ${["avalanche", "snowball", "hybrid"]
            .map(
              (s) =>
                `<button data-debt-strategy="${s}" class="btn ${state.debtStrategy === s ? "primary" : "ghost"}">${
                  s[0].toUpperCase() + s.slice(1)
                }</button>`
            )
            .join("")}
        </div>
        <p class="sub" style="margin-top:8px">${
          total > 0
            ? `Estimated payoff time: <strong>${estMonths} months</strong> with extra ${money(extra)}/month.`
            : "Add debts in onboarding or settings when available. For now, this planner is ready when you add accounts."
        }</p>
      </div>
      <div class="card">
        <div class="row between"><strong>Extra Monthly Payment</strong><strong>${money(extra)}</strong></div>
        <input id="extraDebtInput" class="range" type="range" min="0" max="500" value="${extra}" />
      </div>
      ${debts
        .map(
          (debt) => `<div class="card">
            <div class="row between">
              <div><strong>${debt.name}</strong><div class="sub">${debt.apr}% APR · Min ${money(
            debt.minPayment
          )}</div></div>
              <strong style="color:#ef4444">${money(debt.balance)}</strong>
            </div>
          </div>`
        )
        .join("")}
    </section>`;
}

function renderHustle() {
  subTitle.textContent = "Income side and AI gig recommendations";
  const gap = Math.max(0, state.profile.monthlyIncome - getIncome());
  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <h2 class="title">Side Hustle Coach</h2>
      <p class="sub">${money(state.hustle.monthlyIncome)} earned this month · ${state.hustle.hours} hrs logged</p>
      <div class="kpi-grid">
        <div class="kpi"><div class="label">Income Gap</div><div class="value" style="color:#ef4444">${money(gap)}</div></div>
        <div class="kpi"><div class="label">Best Rate</div><div class="value">$52/hr</div></div>
      </div>
      <div class="card ai">
        <div class="section-label">AI Gap Filler</div>
        <p style="margin:0">You are ${money(gap)} short of target. 2 weekend gigs can bridge it: Notion setup and UX copy.</p>
      </div>
      <div class="card">
        <div class="section-label">Log Hustle Income</div>
        <div class="grid-2">
          <input id="hustleName" class="input" placeholder="Gig name" />
          <input id="hustlePlatform" class="input" placeholder="Platform" />
          <input id="hustleIncome" class="input" type="number" min="0" placeholder="Income" />
          <input id="hustleHours" class="input" type="number" min="0" placeholder="Hours" />
        </div>
        <button id="logHustle" class="btn primary" style="margin-top:8px">Log Gig</button>
      </div>
      <div class="section-label">Active Hustles</div>
      <div class="card">
        ${state.hustle.streams
          .map((h) => {
            const rate = h.hours > 0 ? h.income / h.hours : 0;
            return `<div class="tx">
              <div class="icon">💼</div>
              <div class="meta"><div class="name">${h.name}</div><div class="cat">${h.platform} · ${h.hours} hrs</div></div>
              <div class="amt positive">${money(h.income)} <span class="sub">(${money(rate)}/hr)</span></div>
            </div>`;
          })
          .join("")}
      </div>
    </section>`;
}

function renderCoach() {
  subTitle.textContent = "Conversational AI coach with actions";
  void ensureCoachHistoryLoaded();
  appView.innerHTML = `
    <section class="screen">
      ${renderModuleSwitcher()}
      <h2 class="title">AI Coach</h2>
      <p class="sub">Context-aware guidance with one-tap actions.</p>
      <div class="row wrap" style="margin-bottom:8px">
        <button class="chip" data-chip="How am I doing this month?">How am I doing this month?</button>
        <button class="chip" data-chip="What should I cut?">What should I cut?</button>
        <button class="chip" data-chip="Help me save $500 faster">Help me save $500 faster</button>
      </div>
      <div class="chat-wrap">
        ${state.coach.messages
          .map(
            (m) =>
              `<div class="bubble ${m.role === "ai" ? "ai" : "user"}" data-coach-msg-id="${m.id}">${escapeHtml(
                m.text
              )}</div>`
          )
          .join("")}
        ${coachSending ? `<div class="bubble ai">Thinking...</div>` : ""}
      </div>
      ${
        (state.coach.actionQueue || []).filter((a) => a.status === "pending").length
          ? `<div class="card subtle" style="margin-bottom:8px">
          <div class="section-label">Suggested Actions</div>
          ${(state.coach.actionQueue || [])
            .filter((a) => a.status === "pending")
            .map(
              (a) => `<div style="display:flex;align-items:center;gap:8px;justify-content:space-between;padding:8px 0;border-bottom:1px solid #e2e8f0">
                <div style="font-size:12px;color:#334155">${escapeHtml(a.label)}</div>
                <div style="display:flex;gap:6px;flex-shrink:0">
                  <button class="btn primary" style="padding:6px 10px" data-coach-approve="${a.id}">Approve</button>
                  <button class="btn ghost" style="padding:6px 10px" data-coach-dismiss="${a.id}">Dismiss</button>
                </div>
              </div>`
            )
            .join("")}
        </div>`
          : ""
      }
      <div class="row">
        <input id="coachInput" class="input" placeholder="Ask your coach anything..." />
        <button id="sendCoach" class="btn primary" ${coachSending ? "disabled" : ""}>${
    coachSending ? "..." : "Send"
  }</button>
      </div>
    </section>`;
  scheduleCoachScrollToLatest();
}

function scheduleCoachScrollToLatest() {
  requestAnimationFrame(() => {
    const chat = document.querySelector(".chat-wrap");
    if (!chat) return;
    const maxScrollTop = Math.max(0, chat.scrollHeight - chat.clientHeight);
    chat.scrollTop = coachStickToBottom ? maxScrollTop : Math.min(coachSavedScrollTop, maxScrollTop);
  });
}

function captureCoachScrollState() {
  const chat = document.querySelector(".chat-wrap");
  if (!chat) return;
  const distanceFromBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
  coachStickToBottom = distanceFromBottom <= 24;
  coachSavedScrollTop = coachStickToBottom ? 0 : chat.scrollTop;
}

function updateCoachScrollPreference(chatEl) {
  if (!chatEl) return;
  const distanceFromBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight;
  coachStickToBottom = distanceFromBottom <= 24;
  coachSavedScrollTop = coachStickToBottom ? 0 : chatEl.scrollTop;
}

async function ensureCoachHistoryLoaded() {
  if (coachHistoryLoaded || !getSession()) return;
  coachHistoryLoaded = true;
  try {
    const payload = await apiRequest("/coach/messages?topic=general");
    if (Array.isArray(payload.messages) && payload.messages.length) {
      state.coach.messages = payload.messages;
      saveState();
      if (state.route === "coach") render();
    }
  } catch {
    // Keep local history if backend history fails.
  }
}

function updateCoachBubble(messageId, text) {
  const bubble = document.querySelector(`[data-coach-msg-id="${messageId}"]`);
  if (bubble) bubble.textContent = text;
  scheduleCoachScrollToLatest();
}

function ensureCoachQueue() {
  if (!state.coach) state.coach = { messages: [], actionQueue: [] };
  if (!Array.isArray(state.coach.actionQueue)) state.coach.actionQueue = [];
}

function upsertCoachAction(action) {
  ensureCoachQueue();
  const idx = state.coach.actionQueue.findIndex((a) => a.id === action.id);
  if (idx >= 0) state.coach.actionQueue[idx] = action;
  else state.coach.actionQueue.unshift(action);
}

function executeCoachAction(action) {
  ensureCoachQueue();
  switch (action.type) {
    case "set_budget_limit": {
      const amount = Number(action.payload?.amount || 0);
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid budget amount.");
      state.profile.monthlyBudget = amount;
      break;
    }
    case "add_income": {
      const amount = Number(action.payload?.amount || 0);
      const source = String(action.payload?.source || "Additional income").trim() || "Additional income";
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid income amount.");
      state.transactions.push({
        id: `t${Date.now()}`,
        merchant: source,
        amount: Math.abs(amount),
        category: "Income",
        icon: "💸"
      });
      break;
    }
    case "add_expense": {
      const amount = Number(action.payload?.amount || 0);
      const merchant = String(action.payload?.merchant || "New Expense").trim() || "New Expense";
      const category = String(action.payload?.category || "Other").trim() || "Other";
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Invalid expense amount.");
      state.transactions.push({
        id: `t${Date.now()}`,
        merchant,
        amount: -Math.abs(amount),
        category,
        icon: "🧾"
      });
      break;
    }
    case "update_transaction": {
      const txId = String(action.payload?.transactionId || "");
      const tx = state.transactions.find((t) => t.id === txId);
      if (!tx) throw new Error("Transaction not found.");
      const nextMerchant = String(action.payload?.merchant || tx.merchant).trim() || tx.merchant;
      const nextCategory = String(action.payload?.category || tx.category).trim() || tx.category;
      const rawAmount =
        action.payload?.amount === undefined ? Math.abs(tx.amount) : Number(action.payload?.amount || 0);
      if (!Number.isFinite(rawAmount) || rawAmount < 0) throw new Error("Invalid transaction amount.");
      tx.merchant = nextMerchant;
      tx.category = nextCategory;
      tx.amount = nextCategory === "Income" ? Math.abs(rawAmount) : -Math.abs(rawAmount);
      tx.icon = tx.amount < 0 ? "🧾" : "💸";
      break;
    }
    case "delete_transaction": {
      const txId = String(action.payload?.transactionId || "");
      const idx = state.transactions.findIndex((t) => t.id === txId);
      if (idx === -1) throw new Error("Transaction not found.");
      state.transactions.splice(idx, 1);
      break;
    }
    case "create_goal": {
      const target = Number(action.payload?.target || 0);
      const name = String(action.payload?.name || "New Savings Goal").trim() || "New Savings Goal";
      const emoji = String(action.payload?.emoji || "🎯").trim() || "🎯";
      if (!Number.isFinite(target) || target <= 0) throw new Error("Invalid goal target.");
      state.goals.push({
        id: `g${Date.now()}`,
        name,
        emoji: emoji.slice(0, 4),
        target,
        saved: 0
      });
      break;
    }
    case "contribute_goal": {
      const amount = Number(action.payload?.amount || 0);
      const goalId = String(action.payload?.goalId || "");
      if (!Number.isFinite(amount) || amount <= 0) throw new Error("Invalid contribution amount.");
      const goal = state.goals.find((g) => g.id === goalId) || state.goals[0];
      if (!goal) throw new Error("No goal available for contribution.");
      goal.saved += amount;
      break;
    }
    case "start_challenge": {
      state.streak.current += 1;
      state.streak.best = Math.max(state.streak.best, state.streak.current);
      break;
    }
    default:
      throw new Error("Unknown action type.");
  }
}

function bindEvents() {
  document.querySelectorAll("[data-route]").forEach((el) => {
    el.addEventListener("click", () => setRoute(el.dataset.route));
  });

  const complete = document.getElementById("completeOnboarding");
  if (complete) {
    complete.addEventListener("click", () => {
      const name = document.getElementById("nameInput").value.trim() || "Alex";
      const q1 = document.querySelector('input[name="q1"]:checked')?.value || "Saver";
      const q2 = document.querySelector('input[name="q2"]:checked')?.value || "Saver";
      const q3 = document.querySelector('input[name="q3"]:checked')?.value || "Saver";
      const score = { Saver: 0, Spender: 0, Avoider: 0, Optimizer: 0 };
      [q1, q2, q3].forEach((a) => {
        score[a] = (score[a] || 0) + 1;
      });
      const personality = Object.entries(score).sort((a, b) => b[1] - a[1])[0][0];
      const monthlyIncome = Number(document.getElementById("incomeInput").value || 0);
      const monthlyBudget = Number(document.getElementById("budgetInput").value || 0);
      state.profile = { name, personality, monthlyIncome, monthlyBudget };
      state.onboardingComplete = true;
      state.route = "home";
      addToast(`Setup complete. You are a ${personality}.`);
      saveState();
      render();
    });
  }

  const addTxBtn = document.getElementById("addTx");
  if (addTxBtn) {
    addTxBtn.addEventListener("click", () => {
      const merchant = document.getElementById("txMerchant").value.trim();
      const rawAmount = Number(document.getElementById("txAmount").value);
      const category = document.getElementById("txCategory").value;
      if (!merchant || Number.isNaN(rawAmount)) {
        addToast("Enter item and amount.");
        return;
      }
      const amount = category === "Income" ? Math.abs(rawAmount) : -Math.abs(rawAmount);
      if (editingTxId) {
        const tx = state.transactions.find((t) => t.id === editingTxId);
        if (!tx) {
          editingTxId = null;
          addToast("Transaction not found. Please try again.");
          render();
          return;
        }
        tx.merchant = merchant;
        tx.category = category;
        tx.amount = amount;
        tx.icon = amount < 0 ? "🧾" : "💸";
        editingTxId = null;
        addToast("Transaction updated.");
      } else {
        state.transactions.push({
          id: `t${Date.now()}`,
          merchant,
          amount,
          category,
          icon: amount < 0 ? "🧾" : "💸"
        });
        addToast("Transaction added.");
      }
      saveState();
      render();
    });
  }

  const cancelTxEdit = document.getElementById("cancelTxEdit");
  if (cancelTxEdit) {
    cancelTxEdit.addEventListener("click", () => {
      editingTxId = null;
      render();
    });
  }

  document.querySelectorAll("[data-edit-tx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      editingTxId = btn.dataset.editTx;
      render();
    });
  });

  const addIncomeBtn = document.getElementById("addIncomeBtn");
  if (addIncomeBtn) {
    addIncomeBtn.addEventListener("click", () => {
      const source = document.getElementById("incomeSource").value.trim();
      const amount = Number(document.getElementById("incomeAmount").value);
      if (!source || Number.isNaN(amount)) {
        addToast("Enter income source and amount.");
        return;
      }
      state.transactions.push({
        id: `t${Date.now()}`,
        merchant: source,
        amount: Math.abs(amount),
        category: "Income",
        icon: "💸"
      });
      saveState();
      render();
      addToast("Income added.");
    });
  }

  document.querySelectorAll("[data-sub-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sub = state.subscriptions.find((s) => s.id === btn.dataset.subToggle);
      if (!sub) return;
      sub.status = sub.status === "active" ? "paused" : "active";
      saveState();
      render();
      addToast(`${sub.name} set to ${sub.status}.`);
    });
  });

  document.querySelectorAll("[data-sub-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = state.subscriptions.findIndex((s) => s.id === btn.dataset.subCancel);
      if (idx === -1) return;
      const [deleted] = state.subscriptions.splice(idx, 1);
      saveState();
      render();
      addToast(`${deleted.name} cancelled.`);
    });
  });

  document.querySelectorAll("[data-goal-add]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const goal = state.goals.find((g) => g.id === btn.dataset.goalAdd);
      const input = document.getElementById(`goal-input-${btn.dataset.goalAdd}`);
      const value = Number(input.value || 0);
      if (!goal || value <= 0) {
        addToast("Enter a valid contribution.");
        return;
      }
      goal.saved += value;
      state.streak.current += 1;
      state.streak.best = Math.max(state.streak.best, state.streak.current);
      saveState();
      render();
      addToast(`Added ${money(value)} to ${goal.name}.`);
    });
  });

  const addGoalBtn = document.getElementById("addGoalBtn");
  if (addGoalBtn) {
    addGoalBtn.addEventListener("click", () => {
      const name = document.getElementById("goalName").value.trim();
      const target = Number(document.getElementById("goalTarget").value || 0);
      const emoji = (document.getElementById("goalEmoji").value || "🎯").trim() || "🎯";
      if (!name || target <= 0) {
        addToast("Enter goal name and target amount.");
        return;
      }
      state.goals.push({
        id: `g${Date.now()}`,
        name,
        emoji: emoji.slice(0, 4),
        target,
        saved: 0
      });
      saveState();
      render();
      addToast("Goal created.");
    });
  }

  const debtSlider = document.getElementById("extraDebtInput");
  if (debtSlider) {
    debtSlider.addEventListener("input", (e) => {
      state.debtExtraPayment = Number(e.target.value);
      saveState();
      render();
    });
  }

  document.querySelectorAll("[data-debt-strategy]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.debtStrategy = btn.dataset.debtStrategy;
      saveState();
      render();
    });
  });

  const logHustle = document.getElementById("logHustle");
  if (logHustle) {
    logHustle.addEventListener("click", () => {
      const name = document.getElementById("hustleName").value.trim();
      const platform = document.getElementById("hustlePlatform").value.trim();
      const income = Number(document.getElementById("hustleIncome").value || 0);
      const hours = Number(document.getElementById("hustleHours").value || 0);
      if (!name || !platform || income <= 0) {
        addToast("Please fill gig name, platform, and income.");
        return;
      }
      state.hustle.streams.push({
        id: `h${Date.now()}`,
        name,
        platform,
        income,
        hours
      });
      state.hustle.monthlyIncome += income;
      state.hustle.hours += hours;
      saveState();
      render();
      addToast("Hustle income logged.");
    });
  }

  const aiActionBtn = document.querySelector("[data-ai-action]");
  if (aiActionBtn) {
    aiActionBtn.addEventListener("click", () => {
      const action = aiActionBtn.dataset.aiAction;
      if (action === "Move $120") {
        if (!state.goals.length) {
          addToast("Create a savings goal first.");
          return;
        }
        state.goals[0].saved += 120;
      } else if (action === "Pause dormant") {
        state.subscriptions.forEach((s) => {
          if (s.usedDaysAgo >= 14) s.status = "paused";
        });
      } else if (action === "Start challenge") {
        state.streak.current += 1;
        addToast(`Challenge started. Streak is now ${state.streak.current} day(s).`);
        saveState();
        render();
        return;
      }
      saveState();
      render();
      addToast(`Action completed: ${action}`);
    });
  }

  document.querySelectorAll("[data-chip]").forEach((chip) => {
    chip.addEventListener("click", () => sendCoachMessage(chip.dataset.chip));
  });

  const chatWrap = document.querySelector(".chat-wrap");
  if (chatWrap) {
    chatWrap.addEventListener("scroll", () => updateCoachScrollPreference(chatWrap), { passive: true });
  }

  const sendBtn = document.getElementById("sendCoach");
  if (sendBtn) {
    sendBtn.addEventListener("click", () => {
      const input = document.getElementById("coachInput");
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      sendCoachMessage(text);
    });
  }

  document.querySelectorAll("[data-coach-approve]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ensureCoachQueue();
      const action = state.coach.actionQueue.find((a) => a.id === btn.dataset.coachApprove);
      if (!action) return;
      try {
        executeCoachAction(action);
        action.status = "completed";
        state.coach.messages.push({
          id: `m${Date.now()}`,
          role: "ai",
          text: `Done: ${action.label}`
        });
        addToast("Action completed.");
      } catch (err) {
        addToast(`Action failed: ${err.message}`);
      }
      saveState();
      render();
    });
  });

  document.querySelectorAll("[data-coach-dismiss]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ensureCoachQueue();
      const action = state.coach.actionQueue.find((a) => a.id === btn.dataset.coachDismiss);
      if (!action) return;
      action.status = "dismissed";
      saveState();
      render();
    });
  });
}

async function sendCoachMessage(text) {
  if (coachSending) return;
  coachSending = true;
  const userMsg = { id: `m${Date.now()}`, role: "user", text };
  const aiMsg = { id: `m${Date.now() + 1}`, role: "ai", text: "" };
  state.coach.messages.push(userMsg, aiMsg);
  saveState();
  render();

  try {
    const response = await apiFetch("/coach/stream", {
      method: "POST",
      body: JSON.stringify({ message: text, topic: "general" })
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) || {};
      throw new Error(payload.error || `Coach request failed (${response.status})`);
    }
    if (!response.body) {
      throw new Error("No stream body returned from coach endpoint.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalText = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let evt = null;
        try {
          evt = JSON.parse(line);
        } catch {
          continue;
        }
        if (evt.type === "token") {
          finalText += evt.text || "";
          aiMsg.text = finalText;
          updateCoachBubble(aiMsg.id, finalText);
        } else if (evt.type === "action_proposal" && evt.action) {
          upsertCoachAction(evt.action);
          saveState();
        } else if (evt.type === "done" && evt.message?.text) {
          finalText = evt.message.text;
          aiMsg.text = finalText;
          updateCoachBubble(aiMsg.id, finalText);
        } else if (evt.type === "error") {
          throw new Error(evt.error || "Coach stream failed.");
        }
      }
    }

    if (!aiMsg.text.trim()) {
      aiMsg.text = "I could not generate a response right now. Please try again.";
    }
    saveState();
  } catch (err) {
    aiMsg.text = `Coach error: ${err.message || "Please try again."}`;
    saveState();
  } finally {
    coachSending = false;
    render();
  }
}
